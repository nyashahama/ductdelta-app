package store_test

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/nyashahama/ductdelta-app/internal/app"
	"github.com/nyashahama/ductdelta-app/internal/auth"
	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/store"
	"github.com/nyashahama/ductdelta-app/internal/testkit"
)

type fieldTest struct {
	pool              *pgxpool.Pool
	app               *app.Field
	owner             *pgx.Conn
	sessions          *store.Sessions
	tech, lead, other auth.Principal
}

func openFieldTest(t *testing.T) fieldTest {
	t.Helper()
	ctx := t.Context()
	cluster := testkit.StartPostgres(t)
	if err := store.MigrateUp(ctx, cluster.OwnerDSN); err != nil {
		t.Fatal(err)
	}
	owner, err := pgx.Connect(ctx, cluster.OwnerDSN)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = owner.Close(context.Background()) })
	pool, err := store.OpenPool(ctx, cluster.AppDSN, 0, 5)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)

	makeActor := func(email string, role auth.Role, tenantID domain.TenantID) auth.Principal {
		t.Helper()
		if tenantID.IsZero() {
			var rawTenant string
			if err := owner.QueryRow(ctx, `INSERT INTO tenants (name) VALUES ('Synthetic contractor') RETURNING id::text`).Scan(&rawTenant); err != nil {
				t.Fatal(err)
			}
			tenantID, err = domain.ParseTenantID(rawTenant)
			if err != nil {
				t.Fatal(err)
			}
		}
		var userText string
		err := owner.QueryRow(ctx, `INSERT INTO users (tenant_id, name, email, role)
			VALUES ($1, 'Synthetic user', $2, $3) RETURNING id::text`, tenantID.String(), email, role).Scan(&userText)
		if err != nil {
			t.Fatal(err)
		}
		userID, err := domain.ParseUserID(userText)
		if err != nil {
			t.Fatal(err)
		}
		return auth.Principal{TenantID: tenantID, UserID: userID, Role: role}
	}
	tech := makeActor("field-tech@example.test", auth.Tech, domain.TenantID{})
	lead := makeActor("field-lead@example.test", auth.Lead, tech.TenantID)
	other := makeActor("field-other@example.test", auth.Tech, domain.TenantID{})
	return fieldTest{pool: pool, app: app.NewField(store.NewField(pool)), owner: owner, sessions: store.NewSessions(pool), tech: tech, lead: lead, other: other}
}

func TestFieldJobsScopeAndCreateReplay(t *testing.T) {
	f := openFieldTest(t)
	ctx := t.Context()
	id, _ := domain.ParseJobID("01999724-7596-7707-8a20-fd53f31d5ca1")
	fault := "Fan fails to start"
	input := domain.JobInput{ID: id, ReportedFault: &fault}
	job, created, err := f.app.CreateJob(ctx, f.tech, input, "create")
	if err != nil || !created || job.ID != id || job.Status != domain.JobOpen || *job.AssignedTo != f.tech.UserID {
		t.Fatalf("create job = %+v, %t, %v", job, created, err)
	}
	replay, created, err := f.app.CreateJob(ctx, f.tech, input, "retry")
	if err != nil || created || replay.ID != job.ID {
		t.Fatalf("replay job = %+v, %t, %v", replay, created, err)
	}
	different := "Different fault"
	input.ReportedFault = &different
	if _, _, err := f.app.CreateJob(ctx, f.tech, input, "changed"); !errors.Is(err, domain.ErrIdempotencyMismatch) {
		t.Fatalf("mismatched create = %v", err)
	}
	if _, err := f.app.Job(ctx, f.other, id); !errors.Is(err, domain.ErrNotFound) {
		t.Fatalf("foreign tenant job = %v", err)
	}
	if _, err := f.app.Job(ctx, f.lead, id); err != nil {
		t.Fatalf("lead cannot open tenant job: %v", err)
	}
	list, err := f.app.Jobs(ctx, f.tech, domain.JobFilter{Limit: 10})
	if err != nil || len(list) != 1 || list[0].ID != id {
		t.Fatalf("list jobs = %+v, %v", list, err)
	}
	input.ID, _ = domain.ParseJobID("01999724-7596-7707-8a20-fd53f31d5ca2")
	input.AssignedTo = &f.lead.UserID
	if _, _, err := f.app.CreateJob(ctx, f.tech, input, "forbidden"); !errors.Is(err, domain.ErrForbidden) {
		t.Fatalf("tech assigned another user: %v", err)
	}
}

func TestFieldJobVersionedActionsReplayAndProtectAssignment(t *testing.T) {
	f := openFieldTest(t)
	ctx := t.Context()
	id, _ := domain.ParseJobID("01999724-7596-7707-8a20-fd53f31d5cb1")
	job, _, err := f.app.CreateJob(ctx, f.tech, domain.JobInput{ID: id}, "create")
	if err != nil {
		t.Fatal(err)
	}
	key, _ := domain.ParseIdempotencyKey("01999724-7596-7707-8a20-fd53f31d5cb2")
	action := domain.JobAction{ID: id, Version: job.Version, Key: key}
	cancelled, err := f.app.CancelJob(ctx, f.tech, action, "cancel")
	if err != nil || cancelled.Status != domain.JobCancelled || cancelled.ClosedAt == nil || cancelled.Version != job.Version+1 {
		t.Fatalf("cancel = %+v, %v", cancelled, err)
	}
	retry, err := f.app.CancelJob(ctx, f.tech, action, "retry")
	if err != nil || retry.Version != cancelled.Version {
		t.Fatalf("replayed cancel = %+v, %v", retry, err)
	}
	action.Key = domain.IdempotencyKey{}
	if _, err := f.app.CancelJob(ctx, f.tech, action, "stale"); !errors.Is(err, domain.ErrVersionMismatch) {
		t.Fatalf("stale cancel = %v", err)
	}

	id, _ = domain.ParseJobID("01999724-7596-7707-8a20-fd53f31d5cb3")
	job, _, err = f.app.CreateJob(ctx, f.tech, domain.JobInput{ID: id}, "reassign")
	if err != nil {
		t.Fatal(err)
	}
	input := domain.JobUpdate{JobAction: domain.JobAction{ID: id, Version: job.Version}, AssignedTo: &f.lead.UserID}
	if _, err := f.app.UpdateJob(ctx, f.tech, input); !errors.Is(err, domain.ErrForbidden) {
		t.Fatalf("unauthorized reassign = %v", err)
	}
	if _, err := f.app.UpdateJob(ctx, f.lead, input); err != nil {
		t.Fatalf("lead reassign = %v", err)
	}
	if _, err := f.app.Job(ctx, f.tech, id); !errors.Is(err, domain.ErrNotFound) {
		t.Fatalf("former assignee read after reassign = %v", err)
	}
}

func TestConfirmedAssetDuplicatesAndTenantIsolation(t *testing.T) {
	f := openFieldTest(t)
	ctx := t.Context()
	siteID, _ := domain.ParseSiteID("01999724-7596-7707-8a20-fd53f31d5cd1")
	address := "25 Cedar Road, Suite 32"
	site := domain.SiteInput{ID: siteID, Name: "Synthetic site", Address: &address}
	if _, created, err := f.app.CreateSite(ctx, f.tech, site); err != nil || !created {
		t.Fatalf("site created = %t, %v", created, err)
	}
	if _, err := f.app.Site(ctx, f.other, siteID); !errors.Is(err, domain.ErrNotFound) {
		t.Fatalf("foreign tenant site = %v", err)
	}
	first, _ := domain.ParseAssetID("01999724-7596-7707-8a20-fd53f31d5cd2")
	second, _ := domain.ParseAssetID("01999724-7596-7707-8a20-fd53f31d5cd3")
	serial := "A-741"
	input := domain.AssetInput{ID: first, SiteID: siteID, ManufacturerText: "Trane", ModelText: "YSC", Serial: &serial}
	saved, created, err := f.app.CreateAsset(ctx, f.tech, input)
	if err != nil || !created || saved.SiteName != site.Name || saved.SiteAddress == nil || *saved.SiteAddress != address || saved.SiteVersion != 1 || saved.HasManuals {
		t.Fatalf("new asset = %+v, %t, %v", saved, created, err)
	}
	if _, created, err := f.app.CreateAsset(ctx, f.tech, input); err != nil || created {
		t.Fatalf("asset retry created = %t, %v", created, err)
	}
	for _, query := range []string{"synthetic", "tRaNe", "ysc", "  TRANE ysc  ", "A-74", "CEDAR ROAD"} {
		found, err := f.app.Assets(ctx, f.tech, domain.AssetFilter{Query: query, Limit: 50})
		if err != nil || len(found) != 1 || found[0].ID != first {
			t.Errorf("find unit by %q: got %d matches, %v", query, len(found), err)
		}
	}
	if found, err := f.app.Assets(ctx, f.other, domain.AssetFilter{Query: "Trane", Limit: 50}); err != nil || len(found) != 0 {
		t.Fatalf("foreign search returned %d matches, %v", len(found), err)
	}
	input.ID = second
	input.ManufacturerText = "TRANE"
	var conflict *domain.ConflictError
	if _, _, err := f.app.CreateAsset(ctx, f.tech, input); !errors.As(err, &conflict) || conflict.Current.(domain.AssetRecord).ID != first {
		t.Fatalf("duplicate asset = %v", err)
	}
	if _, _, err := f.app.CreateAsset(ctx, f.other, input); !errors.Is(err, domain.ErrNotFound) {
		t.Fatalf("asset linked to foreign site = %v", err)
	}
	// A newer unit from a different manufacturer has the same serial.
	// The exact lookup must run before paging, and only inside this tenant.
	input.ManufacturerText = "Another make"
	if _, created, err := f.app.CreateAsset(ctx, f.tech, input); err != nil || !created {
		t.Fatalf("different make created = %t, %v", created, err)
	}
	filter := domain.AssetFilter{Manufacturer: " trAne ", Serial: " " + serial, Limit: 1}
	if found, err := f.app.Assets(ctx, f.tech, filter); err != nil || len(found) != 1 || found[0].ID != first {
		t.Fatalf("exact serial lookup = %+v, %v", found, err)
	}
	if found, err := f.app.Assets(ctx, f.other, filter); err != nil || len(found) != 0 {
		t.Fatalf("foreign serial lookup returned %d matches, %v", len(found), err)
	}
	for _, wrong := range []string{"A-74", "a-741"} {
		filter.Serial = wrong
		if found, err := f.app.Assets(ctx, f.tech, filter); err != nil || len(found) != 0 {
			t.Fatalf("non-matching serial %q returned %d matches, %v", wrong, len(found), err)
		}
	}
	detail, err := f.app.Asset(ctx, f.tech, first)
	if err != nil || detail.ID != first || len(detail.History) != 0 {
		t.Fatalf("asset detail = %+v, %v", detail, err)
	}
}

func TestEquipmentSearchAcceptsBothFullLengthNames(t *testing.T) {
	f := openFieldTest(t)
	ctx := t.Context()
	for _, tc := range []struct {
		query string
		want  error
	}{
		{strings.Repeat("ü", 100) + " " + strings.Repeat("x", 100), nil},
		{strings.Repeat("x", 202), domain.ErrBadRequest},
	} {
		_, models := f.app.EquipmentModels(ctx, f.tech, tc.query)
		_, assets := f.app.Assets(ctx, f.tech, domain.AssetFilter{Query: tc.query, Limit: 1})
		_, jobs := f.app.Jobs(ctx, f.tech, domain.JobFilter{Query: tc.query, Limit: 1})
		for name, err := range map[string]error{"models": models, "assets": assets, "jobs": jobs} {
			if !errors.Is(err, tc.want) {
				t.Errorf("%s search: got %v, want %v", name, err, tc.want)
			}
		}
	}
}

func TestEquipmentCatalogueRolesAndAssetMatching(t *testing.T) {
	f := openFieldTest(t)
	ctx := t.Context()
	modelID, _ := domain.ParseEquipmentModelID("01999724-7596-7707-8a20-fd53f31d5d11")
	model := domain.EquipmentModelInput{
		EquipmentModel: domain.EquipmentModel{ID: modelID, Manufacturer: "Trane", Family: "Voyager", Kind: "rooftop"},
		ModelPattern:   "^YSC",
	}
	if _, _, err := f.app.CreateEquipmentModel(ctx, f.tech, model); !errors.Is(err, domain.ErrForbidden) {
		t.Fatalf("tech created global model: %v", err)
	}
	if _, created, err := f.app.CreateEquipmentModel(ctx, f.lead, model); err != nil || !created {
		t.Fatalf("lead created model = %t, %v", created, err)
	}
	if _, created, err := f.app.CreateEquipmentModel(ctx, f.lead, model); err != nil || created {
		t.Fatalf("model retry created = %t, %v", created, err)
	}
	model.ModelPattern = "^TS"
	if _, _, err := f.app.CreateEquipmentModel(ctx, f.lead, model); !errors.Is(err, domain.ErrIdempotencyMismatch) {
		t.Fatalf("mismatched model retry = %v", err)
	}
	if items, err := f.app.EquipmentModels(ctx, f.tech, "voyager"); err != nil || len(items) != 1 || items[0].ID != modelID {
		t.Fatalf("own catalogue search = %+v, %v", items, err)
	}
	if items, err := f.app.EquipmentModels(ctx, f.tech, "  TRANE voyager "); err != nil || len(items) != 1 || items[0].ID != modelID {
		t.Errorf("search by the displayed model = %+v, %v", items, err)
	}
	// A tenant's contribution is private to that tenant.
	for _, query := range []string{"voyager", "Trane Voyager"} {
		if items, err := f.app.EquipmentModels(ctx, f.other, query); err != nil || len(items) != 0 {
			t.Fatalf("foreign tenant sees contribution = %+v, %v", items, err)
		}
	}
	jobID := createFixJob(t, f)
	job, err := f.app.JobDetail(ctx, f.tech, jobID)
	if err != nil || job.Asset == nil || job.Asset.EquipmentModelID == nil || *job.Asset.EquipmentModelID != modelID {
		t.Fatalf("confirmed asset match = %+v, %v", job.Asset, err)
	}
}

func TestForeignCatalogueContributionCannotCaptureAssetMatching(t *testing.T) {
	f := openFieldTest(t)
	ctx := t.Context()
	var foreignLeadID string
	if err := f.owner.QueryRow(ctx, `INSERT INTO users (tenant_id, name, email, role)
		VALUES ($1, 'Synthetic lead', 'field-other-lead@example.test', 'lead') RETURNING id::text`,
		f.other.TenantID.String()).Scan(&foreignLeadID); err != nil {
		t.Fatal(err)
	}
	foreignUser, _ := domain.ParseUserID(foreignLeadID)
	foreignLead := auth.Principal{TenantID: f.other.TenantID, UserID: foreignUser, Role: auth.Lead}

	ownID, _ := domain.ParseEquipmentModelID("01999724-7596-7707-8a20-fd53f31d5d31")
	foreignID, _ := domain.ParseEquipmentModelID("01999724-7596-7707-8a20-fd53f31d5d32")
	if _, _, err := f.app.CreateEquipmentModel(ctx, f.lead, domain.EquipmentModelInput{
		EquipmentModel: domain.EquipmentModel{ID: ownID, Manufacturer: "Trane", Family: "Voyager", Kind: "rooftop"},
		ModelPattern:   "^YSC",
	}); err != nil {
		t.Fatal(err)
	}
	// The longest matching pattern wins, so a foreign entry must not be able to
	// redirect this tenant's assets to itself.
	if _, _, err := f.app.CreateEquipmentModel(ctx, foreignLead, domain.EquipmentModelInput{
		EquipmentModel: domain.EquipmentModel{ID: foreignID, Manufacturer: "Trane", Family: "Voyager copy", Kind: "rooftop"},
		ModelPattern:   "^YSC[A-Z0-9-]*",
	}); err != nil {
		t.Fatal(err)
	}
	jobID := createFixJob(t, f)
	job, err := f.app.JobDetail(ctx, f.tech, jobID)
	if err != nil || job.Asset == nil || job.Asset.EquipmentModelID == nil || *job.Asset.EquipmentModelID != ownID {
		t.Fatalf("asset matched a foreign contribution: %+v, %v", job.Asset, err)
	}

	if items, err := f.app.EquipmentModels(ctx, f.lead, "voyager"); err != nil || len(items) != 1 || items[0].ID != ownID {
		t.Fatalf("catalogue lists a foreign contribution: %+v, %v", items, err)
	}
	foreignLink := domain.AssetInput{ID: mustAssetID(t, "01999724-7596-7707-8a20-fd53f31d5d35"),
		SiteID: mustSiteID(t, "01999724-7596-7707-8a20-fd53f31d5d01"), EquipmentModelID: &foreignID, ManufacturerText: "Trane", ModelText: "YSC"}
	if _, _, err := f.app.CreateAsset(ctx, f.tech, foreignLink); !errors.Is(err, domain.ErrNotFound) {
		t.Fatalf("asset linked a foreign model: %v", err)
	}
	// The database refuses the link even for writers that skip the visibility check.
	if _, err := f.owner.Exec(ctx, `INSERT INTO assets (id,tenant_id,site_id,equipment_model_id,manufacturer_text,model_text)
		VALUES (uuidv7(),$1,$2,$3,'Trane','YSC')`, f.tech.TenantID.String(), "01999724-7596-7707-8a20-fd53f31d5d01", foreignID.String()); err == nil {
		t.Fatal("database accepted a link to a foreign contribution")
	}

	// The contributing tenant still matches its own, longer entry.
	siteID, _ := domain.ParseSiteID("01999724-7596-7707-8a20-fd53f31d5d33")
	assetID, _ := domain.ParseAssetID("01999724-7596-7707-8a20-fd53f31d5d34")
	if _, _, err := f.app.CreateSite(ctx, foreignLead, domain.SiteInput{ID: siteID, Name: "Synthetic site"}); err != nil {
		t.Fatal(err)
	}
	asset, _, err := f.app.CreateAsset(ctx, foreignLead, domain.AssetInput{
		ID: assetID, SiteID: siteID, ManufacturerText: "Trane", ModelText: "YSC",
	})
	if err != nil || asset.EquipmentModelID == nil || *asset.EquipmentModelID != foreignID {
		t.Fatalf("contributor lost its own match: %+v, %v", asset, err)
	}
}

func TestAssetConfirmationUsesJobVersionAndRollsBack(t *testing.T) {
	f := openFieldTest(t)
	ctx := t.Context()
	id := createFixJob(t, f)
	job, err := f.app.Job(ctx, f.tech, id)
	if err != nil {
		t.Fatal(err)
	}
	siteID, _ := domain.ParseSiteID("01999724-7596-7707-8a20-fd53f31d5d01")
	assetID, _ := domain.ParseAssetID("01999724-7596-7707-8a20-fd53f31d5d21")
	input := domain.AssetInput{ID: assetID, SiteID: siteID, ManufacturerText: "Trane", ModelText: "Synthetic"}
	action := domain.JobAction{ID: id, Version: job.Version + 1}
	if _, err := f.app.ConfirmAssetForJob(ctx, f.tech, action, input); !errors.Is(err, domain.ErrVersionMismatch) {
		t.Fatalf("stale job confirmation = %v", err)
	}
	if _, err := f.app.Asset(ctx, f.tech, assetID); !errors.Is(err, domain.ErrNotFound) {
		t.Fatalf("asset was saved despite stale job: %v", err)
	}
	action.Version = job.Version
	confirmed, err := f.app.ConfirmAssetForJob(ctx, f.tech, action, input)
	if err != nil || confirmed.AssetID == nil || *confirmed.AssetID != assetID || confirmed.Version != job.Version+1 {
		t.Fatalf("confirmation = %+v, %v", confirmed, err)
	}
}

func TestCatalogueContributionsDeferToOperatorEntriesAndLeaveWithTheirTenant(t *testing.T) {
	f := openFieldTest(t)
	ctx := t.Context()
	var operatorID string
	if err := f.owner.QueryRow(ctx, `WITH m AS (INSERT INTO manufacturers (name) VALUES ('Carrier') RETURNING id)
		INSERT INTO equipment_models (manufacturer_id,family,model_pattern,kind) SELECT id,'48TC','^48TC','rooftop' FROM m
		RETURNING id::text`).Scan(&operatorID); err != nil {
		t.Fatal(err)
	}
	// Contributing an operator family returns the operator entry rather than a private copy.
	copyID, _ := domain.ParseEquipmentModelID("01999724-7596-7707-8a20-fd53f31d5d41")
	model, created, err := f.app.CreateEquipmentModel(ctx, f.lead, domain.EquipmentModelInput{
		EquipmentModel: domain.EquipmentModel{ID: copyID, Manufacturer: "Carrier", Family: "48TC", Kind: "rooftop"}, ModelPattern: "^48TC",
	})
	if err != nil || created || model.ID.String() != operatorID {
		t.Fatalf("operator family contribution = %+v, %t, %v", model, created, err)
	}

	// Offboarding removes the tenant's private contributions.
	var departing string
	if err := f.owner.QueryRow(ctx, `INSERT INTO tenants (name) VALUES ('Departing contractor') RETURNING id::text`).Scan(&departing); err != nil {
		t.Fatal(err)
	}
	if _, err := f.owner.Exec(ctx, `INSERT INTO equipment_models (manufacturer_id,family,model_pattern,kind,contributed_by)
		SELECT id,'Private','^PV','other',$1 FROM manufacturers WHERE name='Carrier'`, departing); err != nil {
		t.Fatal(err)
	}
	if _, err := f.owner.Exec(ctx, `DELETE FROM tenants WHERE id=$1`, departing); err != nil {
		t.Fatal(err)
	}
	var left int
	if err := f.owner.QueryRow(ctx, `SELECT count(*) FROM equipment_models WHERE contributed_by=$1`, departing).Scan(&left); err != nil || left != 0 {
		t.Fatalf("offboarded tenant left %d contributions, %v", left, err)
	}
}

func mustAssetID(t *testing.T, raw string) domain.AssetID {
	t.Helper()
	id, err := domain.ParseAssetID(raw)
	if err != nil {
		t.Fatal(err)
	}
	return id
}

func mustSiteID(t *testing.T, raw string) domain.SiteID {
	t.Helper()
	id, err := domain.ParseSiteID(raw)
	if err != nil {
		t.Fatal(err)
	}
	return id
}

// Patterns are matched by PostgreSQL, so one its regex engine cannot compile
// must never be stored, whoever writes it.
func TestCataloguePatternsMustCompileInPostgres(t *testing.T) {
	f := openFieldTest(t)
	ctx := t.Context()
	if _, err := f.owner.Exec(ctx, `INSERT INTO manufacturers (name) VALUES ('Pattern maker')`); err != nil {
		t.Fatal(err)
	}
	for _, pattern := range []string{`^(?P<family>48TC)$`, `^48TC(`} {
		if _, err := f.owner.Exec(ctx, `INSERT INTO equipment_models (manufacturer_id,family,model_pattern,kind)
			SELECT id,$1,$1,'other' FROM manufacturers WHERE name='Pattern maker'`, pattern); err == nil {
			t.Errorf("stored pattern %q that PostgreSQL cannot compile", pattern)
		}
	}
	// Go's POSIX syntax accepts a repeated quantifier; PostgreSQL's engine does not.
	id, _ := domain.ParseEquipmentModelID("01999724-7596-7707-8a20-fd53f31d5d51")
	_, _, err := f.app.CreateEquipmentModel(ctx, f.lead, domain.EquipmentModelInput{
		EquipmentModel: domain.EquipmentModel{ID: id, Manufacturer: "Pattern maker", Family: "Engine gap", Kind: "other"}, ModelPattern: "^48TC{1,2}{3}",
	})
	if validation, ok := errors.AsType[*domain.ValidationError](err); !ok || validation.Fields[0].Field != "model_pattern" {
		t.Fatalf("pattern PostgreSQL rejects = %v", err)
	}
}

func TestFieldRelinkAfterWrongUnit(t *testing.T) {
	f := openFieldTest(t)
	ctx := t.Context()
	id := createFixJob(t, f)
	runSQL(t, ctx, f.owner, `UPDATE assets SET serial='ORIGINAL-017' WHERE id=(SELECT asset_id FROM jobs WHERE id=$1)`, id.String())
	sid, _ := domain.ParseSessionID("01999724-7596-7707-8a20-fd53f31d5d06")
	if _, err := f.sessions.Start(ctx, f.tech, store.StartSession{ID: sid, JobID: id, Symptom: "Fan stops", Source: "typed"}); err != nil {
		t.Fatal(err)
	}
	job, err := f.app.Job(ctx, f.tech, id)
	if err != nil {
		t.Fatal(err)
	}
	site, _ := domain.ParseSiteID("01999724-7596-7707-8a20-fd53f31d5d01")
	unit, _ := domain.ParseAssetID("01999724-7596-7707-8a20-fd53f31d5d22")
	scan := domain.AssetInput{ID: unit, SiteID: site, ManufacturerText: "Trane", ModelText: "Replacement"}
	action := domain.JobAction{ID: id, Version: job.Version}
	if _, err := f.app.ConfirmAssetForJob(ctx, f.tech, action, scan); !errors.Is(err, domain.ErrInvalidTransition) {
		t.Fatalf("changed equipment during diagnosis: %v", err)
	}
	eid, _ := domain.ParseEventID("01999724-7596-7707-8a20-fd53f31d5d07")
	_, err = f.sessions.Append(ctx, f.tech, sid, domain.Event{ID: eid, Kind: domain.EventAbandoned, Payload: []byte(`{"v":1,"reason":"wrong_asset"}`)})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := f.app.CancelJob(ctx, f.tech, action, "cancel"); !errors.Is(err, domain.ErrInvalidTransition) {
		t.Fatalf("cancel after abandonment: %v", err)
	}
	if _, err := f.app.ConfirmAssetForJob(ctx, f.other, action, scan); !errors.Is(err, domain.ErrNotFound) {
		t.Fatalf("foreign job: %v", err)
	}
	key, _ := domain.ParseIdempotencyKey("01999724-7596-7707-8a20-fd53f31d5d30")
	action.Key = key
	for range 2 {
		changed, err := f.app.ConfirmAssetForJob(ctx, f.tech, action, scan)
		if err != nil || changed.AssetID == nil || *changed.AssetID != unit || changed.Version != job.Version+1 {
			t.Fatalf("scan after abandonment: %+v, %v", changed, err)
		}
	}
	original, err := f.sessions.Get(ctx, f.tech, sid)
	if err != nil {
		t.Fatal(err)
	}
	raw, err := json.Marshal(original)
	if err != nil {
		t.Fatal(err)
	}
	var read struct {
		Equipment map[string]string `json:"equipment_at_start"`
	}
	if err := json.Unmarshal(raw, &read); err != nil {
		t.Fatal(err)
	}
	if len(read.Equipment) != 4 || read.Equipment["id"] != job.AssetID.String() ||
		read.Equipment["manufacturer_text"] != "Trane" || read.Equipment["model_text"] != "YSC" ||
		read.Equipment["serial"] != "ORIGINAL-017" {
		t.Fatalf("ended diagnosis should identify the original unit only, got %v", read.Equipment)
	}
	if _, err := f.sessions.Get(ctx, f.other, sid); !errors.Is(err, domain.ErrNotFound) {
		t.Fatalf("foreign diagnosis: %v", err)
	}
	otherTech := f.lead
	otherTech.Role = auth.Tech
	if _, err := f.sessions.Get(ctx, otherTech, sid); !errors.Is(err, domain.ErrForbidden) {
		t.Fatalf("other technician: %v", err)
	}
	// Picking an existing unit follows the same rule as scanning a new one.
	patch := domain.JobUpdate{JobAction: domain.JobAction{ID: id, Version: job.Version + 1}, AssetID: job.AssetID}
	if _, err := f.app.UpdateJob(ctx, f.tech, patch); err != nil {
		t.Fatalf("choose existing unit: %v", err)
	}
	next, _ := domain.ParseSessionID("01999724-7596-7707-8a20-fd53f31d5d08")
	start, err := f.sessions.Start(ctx, f.tech, store.StartSession{ID: next, JobID: id, Symptom: "Rattle", Source: "typed"})
	if err != nil || start.ID != next {
		t.Fatalf("restart on corrected unit: %+v, %v", start, err)
	}
	job, err = f.app.Job(ctx, f.tech, id)
	if err != nil {
		t.Fatal(err)
	}
	detail, err := f.app.JobDetail(ctx, f.tech, id)
	if err != nil {
		t.Fatal(err)
	}
	// A second start must not orphan the confirmed log on individual or cached workday reads.
	rows, err := f.app.Jobs(ctx, f.tech, domain.JobFilter{Limit: 10, Details: true})
	if err != nil || len(rows) != 1 || rows[0].Details == nil {
		t.Fatalf("refreshed workday = %+v, %v", rows, err)
	}
	for _, links := range []domain.JobLinks{detail.JobLinks, *rows[0].Details} {
		if links.Session == nil || links.Session.ID != next || links.Session.Status != domain.SessionActive {
			t.Fatalf("wrong resumable diagnosis: %+v", links.Session)
		}
		wire, err := json.Marshal(links)
		if err != nil {
			t.Fatal(err)
		}
		var index struct {
			Ended []map[string]string `json:"ended_diagnoses"`
		}
		if err := json.Unmarshal(wire, &index); err != nil {
			t.Fatal(err)
		}
		if len(index.Ended) != 1 || len(index.Ended[0]) != 4 || index.Ended[0]["id"] != sid.String() ||
			index.Ended[0]["job_id"] != id.String() || index.Ended[0]["reason"] != "wrong_asset" ||
			index.Ended[0]["ended_at"] != original.Events[len(original.Events)-1].CreatedAt.UTC().Format(time.RFC3339Nano) {
			t.Fatalf("missing or overexposed ended diagnosis: %+v", index.Ended)
		}
	}
	if _, err := f.app.JobDetail(ctx, otherTech, id); !errors.Is(err, domain.ErrNotFound) {
		t.Fatalf("other technician read job log index: %v", err)
	}
	if rows, err := f.app.Jobs(ctx, f.other, domain.JobFilter{Limit: 10, Details: true}); err != nil || len(rows) != 0 {
		t.Fatalf("foreign job log index = %+v, %v", rows, err)
	}
	patch.Version, patch.AssetID = job.Version, &unit
	if _, err := f.app.UpdateJob(ctx, f.tech, patch); !errors.Is(err, domain.ErrInvalidTransition) {
		t.Fatalf("changed unit during second diagnosis: %v", err)
	}
}

// End the diagnosis on a separate runtime connection immediately after the
// reader gets its current session. No sleeps or race-dependent assertions.
type afterHeader struct {
	done func()
}

type fieldQueryKey struct{}

func (*afterHeader) TraceQueryStart(ctx context.Context, _ *pgx.Conn, q pgx.TraceQueryStartData) context.Context {
	if strings.Contains(q.SQL, "-- name: FieldJobSessionHeaders ") {
		return context.WithValue(ctx, fieldQueryKey{}, true)
	}
	return ctx
}

func (h *afterHeader) TraceQueryEnd(ctx context.Context, _ *pgx.Conn, q pgx.TraceQueryEndData) {
	if ctx.Value(fieldQueryKey{}) == true && q.Err == nil && h.done != nil {
		done := h.done
		h.done = nil
		done()
	}
}

func TestFieldVisitIndexDuringEnd(t *testing.T) {
	f := openFieldTest(t)
	ctx := t.Context()
	id := createFixJob(t, f)
	sid, _ := domain.ParseSessionID("01999724-7596-7707-8a20-fd53f31d5d06")
	if _, err := f.sessions.Start(ctx, f.tech, store.StartSession{ID: sid, JobID: id, Symptom: "Fan stops", Source: "typed"}); err != nil {
		t.Fatal(err)
	}
	var endErr error
	tracer := &afterHeader{done: func() {
		eid, _ := domain.ParseEventID("01999724-7596-7707-8a20-fd53f31d5d07")
		_, endErr = f.sessions.Append(ctx, f.tech, sid, domain.Event{ID: eid, Kind: domain.EventAbandoned, Payload: []byte(`{"v":1,"reason":"other"}`)})
	}}
	config := f.pool.Config()
	config.ConnConfig.Tracer = tracer
	pool, err := pgxpool.NewWithConfig(ctx, config)
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	reader := app.NewField(store.NewField(pool))
	current, err := reader.JobDetail(ctx, f.tech, id)
	if err != nil || tracer.done != nil || endErr != nil {
		t.Fatalf("concurrent read %v, end ran %t with error %v", err, tracer.done == nil, endErr)
	}
	if current.Session == nil || current.Session.Status != domain.SessionActive || len(current.EndedDiagnoses) != 0 {
		t.Fatalf("mixed two versions of the same visit: %+v, %+v", current.Session, current.EndedDiagnoses)
	}
	rows, err := reader.Jobs(ctx, f.tech, domain.JobFilter{Limit: 10, Details: true})
	if err != nil || len(rows) != 1 || rows[0].Details == nil || rows[0].Details.Session == nil ||
		rows[0].Details.Session.Status != domain.SessionAbandoned || len(rows[0].Details.EndedDiagnoses) != 1 ||
		rows[0].Details.EndedDiagnoses[0].ID != sid {
		t.Fatalf("next refresh did not see the whole ending: %+v, %v", rows, err)
	}
}

func TestFieldJobDetailsOnScopedPages(t *testing.T) {
	f := openFieldTest(t)
	ctx := t.Context()
	job := createFixJob(t, f)
	sid, _ := domain.ParseSessionID("01999724-7596-7707-8a20-fd53f31d5d06")
	if _, err := f.sessions.Start(ctx, f.tech, store.StartSession{ID: sid, JobID: job, Symptom: "Fan stops", Source: "typed"}); err != nil {
		t.Fatal(err)
	}
	fix, _ := domain.ParseFixRecordID("01999724-7596-7707-8a20-fd53f31d5d03")
	input := domain.FixClose{SessionID: sid, Fix: domain.FixInput{ID: fix, RootCause: "Loose panel", Action: "Secured panel"}}
	if _, _, err := f.app.CloseFix(ctx, f.tech, input, "close"); err != nil {
		t.Fatal(err)
	}
	other, _ := domain.ParseJobID("01999724-7596-7707-8a20-fd53f31d5db1")
	if _, _, err := f.app.CreateJob(ctx, f.lead, domain.JobInput{ID: other}, "lead"); err != nil {
		t.Fatal(err)
	}
	rows, err := f.app.Jobs(ctx, f.tech, domain.JobFilter{Limit: 10})
	if err != nil || len(rows) != 1 || rows[0].Details != nil {
		t.Fatalf("default scoped page = %+v, %v", rows, err)
	}
	filter := domain.JobFilter{Limit: 10, Details: true}
	rows, err = f.app.Jobs(ctx, f.tech, filter)
	if err != nil || len(rows) != 1 || rows[0].ID != job || rows[0].Details == nil {
		t.Fatalf("technician page = %+v, %v", rows, err)
	}
	d := rows[0].Details
	if d.Asset == nil || d.Asset.SiteName != "Synthetic site" || d.Session == nil ||
		d.Session.ID != sid || d.Session.Status != domain.SessionClosed || d.Session.JobID != job ||
		d.FixRecordID == nil || *d.FixRecordID != fix || len(d.FixRecordIDs) != 1 || d.FixRecordIDs[0] != fix {
		t.Fatalf("job details = %+v", d)
	}
	if rows, err = f.app.Jobs(ctx, f.other, filter); err != nil || len(rows) != 0 {
		t.Fatalf("foreign page = %+v, %v", rows, err)
	}
	if rows, err = f.app.Jobs(ctx, f.lead, filter); err != nil || len(rows) != 2 || rows[0].ID != other ||
		rows[0].Details == nil || rows[0].Details.Asset != nil || rows[0].Details.Session != nil ||
		rows[0].Details.FixRecordIDs == nil || len(rows[0].Details.FixRecordIDs) != 0 || rows[1].Details.Asset == nil {
		t.Fatalf("team page = %+v, %v", rows, err)
	}
	filter.Mine = true
	if rows, err = f.app.Jobs(ctx, f.lead, filter); err != nil || len(rows) != 1 || rows[0].ID != other {
		t.Fatalf("own page = %+v, %v", rows, err)
	}
}

func TestEquipmentHistoryLinksRespectJobAndReportAccess(t *testing.T) {
	f := openFieldTest(t)
	ctx := t.Context()
	job := createFixJob(t, f)
	sid, _ := domain.ParseSessionID("01999724-7596-7707-8a20-fd53f31d5d06")
	if _, err := f.sessions.Start(ctx, f.tech, store.StartSession{ID: sid, JobID: job, Symptom: "Intermittent fan", Source: "typed"}); err != nil {
		t.Fatal(err)
	}
	id, _ := domain.ParseFixRecordID("01999724-7596-7707-8a20-fd53f31d5d03")
	fix, _, err := f.app.CloseFix(ctx, f.tech, domain.FixClose{
		SessionID: sid, Fix: domain.FixInput{ID: id, RootCause: "Loose panel", Action: "Secured panel"},
	}, "close")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := f.app.ReviewFix(ctx, f.lead, domain.FixReview{
		ID: fix.ID, Version: fix.Version, OutcomeOverride: domain.OutcomeHeld, Note: "Confirmed at follow-up",
	}, "review"); err != nil {
		t.Fatal(err)
	}
	check := func(viewer auth.Principal, jobAccess, reportAccess bool) {
		t.Helper()
		unit, err := f.app.Asset(ctx, viewer, fix.AssetID)
		if err != nil || len(unit.History) != 1 {
			t.Fatalf("history: %v, %v", unit.History, err)
		}
		record := unit.History[0]
		if record.OutcomeSource == nil || *record.OutcomeSource != domain.OutcomeLead {
			t.Fatalf("repair outcome missing provenance: %+v", record)
		}
		data, err := json.Marshal(record)
		if err != nil {
			t.Fatal(err)
		}
		var link struct {
			CanOpen    *bool `json:"can_open_job"`
			JobVersion *int  `json:"job_version"`
		}
		if err := json.Unmarshal(data, &link); err != nil || link.CanOpen == nil || *link.CanOpen != jobAccess ||
			(record.SessionID != nil) != jobAccess || (record.FixRecordID != nil) != reportAccess ||
			record.RootCause == nil || *record.RootCause != fix.RootCause {
			t.Fatalf("expected job=%v and report=%v in history, got %s", jobAccess, reportAccess, data)
		}
		detail, err := f.app.Job(ctx, viewer, job)
		if (err == nil) != jobAccess {
			t.Fatalf("job access disagrees with history: %v", err)
		}
		if (link.JobVersion != nil) != jobAccess || (jobAccess && *link.JobVersion != detail.Version) {
			t.Fatalf("history job version, access %v: got %s, job version %d", jobAccess, data, detail.Version)
		}
		if _, err := f.app.Fix(ctx, viewer, id); (err == nil) != reportAccess {
			t.Fatalf("report access disagrees with history: %v", err)
		}
	}
	colleague := f.tech
	colleague.UserID, _ = domain.ParseUserID("01999724-7596-7707-8a20-fd53f31d5d09")
	runSQL(t, ctx, f.owner, "INSERT INTO users(id,tenant_id,name,email,role) VALUES($1,$2,'Second','coworker@example.test','tech')", colleague.UserID.String(), f.tech.TenantID.String())
	check(f.tech, true, true)
	check(f.lead, true, true)
	check(colleague, false, false)
	if _, err := f.app.Asset(ctx, f.other, fix.AssetID); !errors.Is(err, domain.ErrNotFound) {
		t.Fatalf("asset outside company: %v", err)
	}
	runSQL(t, ctx, f.owner, "UPDATE jobs SET assigned_to=$1 WHERE id=$2", colleague.UserID.String(), job.String())
	check(f.tech, false, true)
	check(colleague, true, true)
}

func TestFieldReopenedRepairKeepsItsEquipment(t *testing.T) {
	f := openFieldTest(t)
	ctx := t.Context()
	id := createFixJob(t, f)
	fix, _ := domain.ParseFixRecordID("01999724-7596-7707-8a20-fd53f31d5d03")
	input := domain.FixClose{JobID: id, Fix: domain.FixInput{ID: fix, RootCause: "Loose panel", Action: "Secured panel"}}
	if _, _, err := f.app.CloseFix(ctx, f.tech, input, "manual"); err != nil {
		t.Fatal(err)
	}
	job, err := f.app.Job(ctx, f.tech, id)
	if err != nil {
		t.Fatal(err)
	}
	reopened, err := f.app.ReopenJob(ctx, f.lead, domain.JobAction{ID: id, Version: job.Version}, "Rattle persists", "reopen")
	if err != nil {
		t.Fatal(err)
	}
	site, _ := domain.ParseSiteID("01999724-7596-7707-8a20-fd53f31d5d01")
	unit, _ := domain.ParseAssetID("01999724-7596-7707-8a20-fd53f31d5d22")
	scan := domain.AssetInput{ID: unit, SiteID: site, ManufacturerText: "Trane", ModelText: "Replacement"}
	if _, err := f.app.ConfirmAssetForJob(ctx, f.tech, domain.JobAction{ID: id, Version: reopened.Version}, scan); !errors.Is(err, domain.ErrInvalidTransition) {
		t.Fatalf("changed equipment on a job with a confirmed repair: %v", err)
	}
}

func TestDayQueueFindsEarlierWorkAndPreservesScope(t *testing.T) {
	f := openFieldTest(t)
	ctx := t.Context()
	_, err := f.owner.Exec(ctx, `
		INSERT INTO jobs(id,tenant_id,assigned_to,created_by,status,opened_at,closed_at,reported_fault)
		SELECT uuidv7(),$1,$2,$2,'open',now(),NULL,'Waiting' FROM generate_series(1,51)`, f.tech.TenantID.String(), f.tech.UserID.String())
	if err != nil {
		t.Fatal(err)
	}
	_, err = f.owner.Exec(ctx, `
		INSERT INTO jobs(id,tenant_id,assigned_to,created_by,status,opened_at,closed_at,reported_fault) VALUES
		(uuidv7(),$1,$2,$2,'in_progress',now()-interval '1 month',NULL,'Unfinished'),
		(uuidv7(),$1,$3,$3,'in_progress',now(),NULL,'Another technician'),
		(uuidv7(),$1,$2,$2,'closed',now()-interval '1 month',now(),'Latest'),
		(uuidv7(),$1,$2,$2,'closed',now()-interval '3 days',now()-interval '1 day','Earlier')`,
		f.tech.TenantID.String(), f.tech.UserID.String(), f.lead.UserID.String())
	if err != nil {
		t.Fatal(err)
	}
	first, err := f.app.Jobs(ctx, f.tech, domain.JobFilter{Limit: 1})
	if err != nil || len(first) != 1 || first[0].Status != domain.JobOpen {
		t.Fatalf("default order changed: %+v, %v", first, err)
	}
	filter := domain.JobFilter{View: domain.JobDay, Limit: 50, Details: true}
	page, err := f.app.Jobs(ctx, f.tech, filter)
	if err != nil || len(page) != 50 || page[0].Status != domain.JobInProgress || page[0].Details == nil {
		t.Fatalf("in-progress job missing from first page of %d jobs: %v", len(page), err)
	}
	if *page[0].ReportedFault != "Unfinished" {
		t.Fatalf("unexpected first job: %+v", page[0])
	}
	filter.Before = page[49].Cursor(filter.View)
	filter.Limit = 3
	page, err = f.app.Jobs(ctx, f.tech, filter)
	if err != nil || len(page) != 3 || page[0].Status != domain.JobOpen || page[1].Status != domain.JobOpen || *page[2].ReportedFault != "Latest" {
		t.Fatalf("second page = %+v, %v", page, err)
	}
	filter.Before = page[2].Cursor(filter.View)
	page, err = f.app.Jobs(ctx, f.tech, filter)
	if err != nil || len(page) != 1 || *page[0].ReportedFault != "Earlier" {
		t.Fatalf("last page = %+v, %v", page, err)
	}
	if other, err := f.app.Jobs(ctx, f.other, domain.JobFilter{View: domain.JobDay, Limit: 10}); err != nil || len(other) != 0 {
		t.Fatalf("other tenant's queue = %+v, %v", other, err)
	}
}

func TestPastVisitsOrderByCompletionAndStayInScope(t *testing.T) {
	f := openFieldTest(t)
	ctx := t.Context()
	_, err := f.owner.Exec(ctx, `
		INSERT INTO jobs(id,tenant_id,assigned_to,created_by,status,opened_at,closed_at,reported_fault) VALUES
		(uuidv7(),$1,$2,$2,'open',now(),NULL,'Waiting'),
		(uuidv7(),$1,$2,$2,'closed',now()-interval '1 month',now(),'Latest'),
		(uuidv7(),$1,$2,$2,'cancelled',now()-interval '4 days',now()-interval '1 day','Cancelled'),
		(uuidv7(),$1,$2,$2,'closed',now()-interval '3 days',now()-interval '1 day','Earlier'),
		(uuidv7(),$1,$3,$3,'closed',now()-interval '1 day',now(),'Another technician')`,
		f.tech.TenantID.String(), f.tech.UserID.String(), f.lead.UserID.String())
	if err != nil {
		t.Fatal(err)
	}

	filter := domain.JobFilter{View: domain.JobHistory, Limit: 1, Details: true}
	seen := map[string]bool{}
	for i := range 3 {
		page, err := f.app.Jobs(ctx, f.tech, filter)
		if err != nil || len(page) != 1 || page[0].Details == nil || page[0].ReportedFault == nil {
			t.Fatalf("history page %d = %+v, %v", i, page, err)
		}
		item := page[0]
		if item.ClosedAt == nil || (i == 0 && *item.ReportedFault != "Latest") {
			t.Fatalf("wrong completion order on page %d: %+v", i, item)
		}
		seen[*item.ReportedFault] = true
		filter.Before = item.Cursor(domain.JobHistory)
	}
	if !seen["Latest"] || !seen["Cancelled"] || !seen["Earlier"] {
		t.Fatalf("wrong history after paging: %v", seen)
	}
	if extra, err := f.app.Jobs(ctx, f.tech, filter); err != nil || len(extra) != 0 {
		t.Fatalf("unexpected extra visit: %+v, %v", extra, err)
	}
	for _, tc := range []struct {
		actor auth.Principal
		mine  bool
		count int
	}{{f.lead, false, 4}, {f.lead, true, 1}, {f.other, false, 0}} {
		got, err := f.app.Jobs(ctx, tc.actor, domain.JobFilter{View: domain.JobHistory, Mine: tc.mine, Limit: 20})
		if err != nil || len(got) != tc.count {
			t.Errorf("history for %v, mine=%t: %d, %v", tc.actor.Role, tc.mine, len(got), err)
		}
	}
}

func TestJobSearchUsesTheWholeAssignmentAndPreservesScope(t *testing.T) {
	f := openFieldTest(t)
	ctx := t.Context()
	siteID := mustSiteID(t, "01999724-7596-7707-8a20-fd53f31d5cd1")
	assetID := mustAssetID(t, "01999724-7596-7707-8a20-fd53f31d5cd2")
	address := "21 Garden Lane"
	if _, _, err := f.app.CreateSite(ctx, f.tech, domain.SiteInput{ID: siteID, Name: "Glasshouse Hotel", Address: &address}); err != nil {
		t.Fatal(err)
	}
	serial := "Z-481"
	_, _, err := f.app.CreateAsset(ctx, f.tech, domain.AssetInput{
		ID: assetID, SiteID: siteID, ManufacturerText: "Aurora", ModelText: "ARC-68", Serial: &serial,
	})
	if err != nil {
		t.Fatal(err)
	}
	create := func(raw, fault string, who auth.Principal, unit *domain.AssetID) domain.JobRecord {
		t.Helper()
		id, err := domain.ParseJobID(raw)
		if err != nil {
			t.Fatal(err)
		}
		job, _, err := f.app.CreateJob(ctx, who, domain.JobInput{ID: id, ReportedFault: &fault, AssetID: unit}, raw)
		if err != nil {
			t.Fatal(err)
		}
		return job
	}
	linked := create("01999724-7596-7707-8a20-fd53f31d5ca1", "Fan vibration", f.tech, &assetID)
	noUnit := create("01999724-7596-7707-8a20-fd53f31d5ca2", "Fan stopped", f.tech, nil)
	create("01999724-7596-7707-8a20-fd53f31d5ca3", "Fan noise", f.lead, &assetID)
	if _, err := f.owner.Exec(ctx, "UPDATE jobs SET external_ref = 'WO_457' WHERE id=$1", noUnit.ID.String()); err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		actor auth.Principal
		query string
		count int
		want  domain.JobID
	}{
		{f.tech, "  Garden LANE  ", 1, linked.ID}, {f.other, address, 0, domain.JobID{}},
		{f.tech, "  House hotel  ", 1, linked.ID}, {f.tech, "aurora", 1, linked.ID},
		{f.tech, "AuRoRa ARC-68", 1, linked.ID}, {f.other, "Aurora ARC-68", 0, domain.JobID{}},
		{f.tech, "arc-68", 1, linked.ID}, {f.tech, "z-48", 1, linked.ID},
		{f.tech, "fan", 2, domain.JobID{}}, {f.tech, "WO_45", 1, noUnit.ID},
		{f.tech, "%", 0, domain.JobID{}}, {f.tech, "wo%45", 0, domain.JobID{}},
		{f.other, "Glasshouse", 0, domain.JobID{}}, {f.lead, "Glasshouse", 2, domain.JobID{}},
	} {
		got, err := f.app.Jobs(ctx, tc.actor, domain.JobFilter{Query: tc.query, Limit: 10})
		if err != nil || len(got) != tc.count || (!tc.want.IsZero() && got[0].ID != tc.want) {
			t.Errorf("search %q as %s returned %+v, %v", tc.query, tc.actor.Role, got, err)
		}
	}
	rows, err := f.app.Jobs(ctx, f.tech, domain.JobFilter{Query: address, Limit: 1, Details: true})
	if err != nil || len(rows) != 1 || rows[0].Details == nil || rows[0].Details.Asset == nil {
		t.Fatalf("visit at matching address = %+v, %v", rows, err)
	}
	unit := rows[0].Details.Asset
	if unit.SiteAddress == nil || *unit.SiteAddress != address || unit.SiteVersion != 1 {
		t.Fatalf("visit location = %+v", unit)
	}
	first, err := f.app.Jobs(ctx, f.tech, domain.JobFilter{Query: " fan ", Limit: 1})
	if err != nil || len(first) != 1 {
		t.Fatalf("first match = %+v, %v", first, err)
	}
	cursor := first[0].Cursor(domain.JobQueue)
	more, err := f.app.Jobs(ctx, f.tech, domain.JobFilter{Query: "fan", Limit: 1, Before: cursor})
	if err != nil || len(more) != 1 || first[0].ID == more[0].ID {
		t.Fatalf("next match = %+v, %v", more, err)
	}
	onlyMine, err := f.app.Jobs(ctx, f.lead, domain.JobFilter{Mine: true, Query: "hotel", Limit: 10})
	if err != nil || len(onlyMine) != 1 || *onlyMine[0].AssignedTo != f.lead.UserID {
		t.Fatalf("scoped search = %+v, %v", onlyMine, err)
	}
}
