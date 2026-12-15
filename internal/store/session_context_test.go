package store_test

import (
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"sync"
	"testing"

	"github.com/jackc/pgx/v5"
	"github.com/nyashahama/ductdelta-app/internal/auth"
	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/store"
	"github.com/nyashahama/ductdelta-app/internal/testkit"
)

func TestSessionGenerationKeepsStartContext(t *testing.T) {
	pg := testkit.StartPostgres(t)
	ctx := t.Context()
	if err := store.MigrateUp(ctx, pg.OwnerDSN); err != nil {
		t.Fatal(err)
	}
	pool, err := store.OpenPool(ctx, pg.AppDSN, 0, 4)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	db := connectOwner(t, ctx, pg.OwnerDSN)
	f := seedServiceFixture(t, ctx, db, "Frozen session")
	foreign := seedServiceFixture(t, ctx, db, "Other tenant")
	model := uuidText(t, ctx, db)
	replacementModel := uuidText(t, ctx, db)
	runSQL(t, ctx, db, "INSERT INTO manufacturers(name) VALUES('Synthetic catalogue')")
	runSQL(t, ctx, db, `INSERT INTO equipment_models(id,manufacturer_id,family,model_pattern,kind)
		SELECT $1::uuid,id,'Original family','.*','rooftop' FROM manufacturers WHERE name='Synthetic catalogue'
		UNION ALL SELECT $2::uuid,id,'Different family','.*','split' FROM manufacturers WHERE name='Synthetic catalogue'`, model, replacementModel)
	runSQL(t, ctx, db, `UPDATE assets SET equipment_model_id=$2, serial='SERIAL-1', refrigerant='R-410A',
		voltage='230 V', installed_on='2020-02-03' WHERE id=$1`, f.asset, model)
	runSQL(t, ctx, db, "UPDATE documents SET status='processing' WHERE id=$1", f.doc)
	runSQL(t, ctx, db, `INSERT INTO document_models(tenant_id,document_id,equipment_model_id)
		VALUES($1,$2,$3),($4,$5,$3)`, f.tenant, f.doc, model, foreign.tenant, foreign.doc)
	runSQL(t, ctx, db, `INSERT INTO fault_codes(tenant_id,document_id,page_id,code,meaning)
		SELECT $1::uuid,$2::uuid,$3::uuid,'Z'||to_char(n,'FM000'),repeat('x',200) FROM generate_series(151,1,-1) n
		UNION ALL SELECT $4::uuid,$5::uuid,$6::uuid,'A-FOREIGN','Foreign code'`, f.tenant, f.doc, f.page, foreign.tenant, foreign.doc, foreign.page)
	addIneligibleSessionManuals(t, db, f, model, replacementModel)
	tenant, _ := domain.ParseTenantID(f.tenant)
	user, _ := domain.ParseUserID(f.user)
	asset, _ := domain.ParseAssetID(f.asset)
	modelID, _ := domain.ParseEquipmentModelID(model)
	jobID, _ := domain.ParseJobID(uuidText(t, ctx, db))
	sessionID, _ := domain.ParseSessionID(uuidText(t, ctx, db))
	otherAsset := uuidText(t, ctx, db)
	runSQL(t, ctx, db, "INSERT INTO assets(id,tenant_id,site_id,manufacturer_text,model_text) VALUES($1,$2,$3,'Synthetic','Replacement')", otherAsset, f.tenant, f.site)
	runSQL(t, ctx, db, "INSERT INTO jobs(id,tenant_id,asset_id,created_by,assigned_to) VALUES($1,$2,$3,$4,$4)", jobID.String(), f.tenant, f.asset, f.user)
	runSQL(t, ctx, db, `UPDATE jobs SET opened_at=now()-interval '1 day', reported_fault=repeat('x',300) WHERE id=$1`, f.job)
	runSQL(t, ctx, db, `INSERT INTO fix_records(id,tenant_id,job_id,asset_id,symptom,root_cause,action,confirmed_by,editable_until,outcome,outcome_source)
		VALUES(uuidv7(),$1,$2,$3,'Synthetic','Old supported cause','Old action',$4,now(),'held','lead')`, f.tenant, f.job, f.asset, f.user)
	runSQL(t, ctx, db, `INSERT INTO jobs(id,tenant_id,asset_id,created_by,opened_at,reported_fault)
		SELECT uuidv7(), $1::uuid, $2::uuid, $3::uuid, now()-n*interval '1 day', 'Earlier '||n FROM generate_series(2,7) n
		UNION ALL SELECT uuidv7(), $1::uuid, $4::uuid, $3::uuid, now(), 'Different asset'
		UNION ALL SELECT uuidv7(), $1::uuid, $2::uuid, $3::uuid, now()+interval '1 day', 'Future job'`, f.tenant, f.asset, f.user, otherAsset)
	sessions := store.NewSessions(pool)
	start, err := sessions.Start(ctx, auth.Principal{TenantID: tenant, UserID: user, Role: auth.Tech}, store.StartSession{
		ID: sessionID, JobID: jobID, Symptom: "Synthetic issue", Source: "typed",
	})
	if err != nil || start.Lease == nil {
		t.Fatalf("start = %+v, %v", start, err)
	}
	runSQL(t, ctx, db, "UPDATE jobs SET asset_id=$2 WHERE id=$1", jobID.String(), otherAsset)
	runSQL(t, ctx, db, "UPDATE assets SET model_text='Edited',equipment_model_id=$2 WHERE id=$1", f.asset, replacementModel)
	runSQL(t, ctx, db, "UPDATE equipment_models SET family='Edited family' WHERE id=$1", model)
	runSQL(t, ctx, db, "UPDATE fix_records SET root_cause='Edited cause' WHERE job_id=$1", f.job)
	runSQL(t, ctx, db, "DELETE FROM fault_codes WHERE document_id=$1", f.doc)
	runSQL(t, ctx, db, "DELETE FROM document_models WHERE document_id=$1", f.doc)
	runSQL(t, ctx, db, "UPDATE tenants SET unit_system='metric' WHERE id=$1", f.tenant)
	got, err := sessions.Generation(ctx, tenant, sessionID, *start.Lease)
	if err != nil {
		t.Fatal(err)
	}
	if got.AssetID != asset || got.ModelID == nil || *got.ModelID != modelID {
		t.Fatalf("generation read post-start asset or model: asset=%s model=%v", got.AssetID, got.ModelID)
	}
	var frozen struct {
		Source     string
		UnitSystem string `json:"unit_system"`
		Nameplate  struct {
			Manufacturer, Model, Refrigerant, Voltage string
			Serial                                    string
			InstalledOn                               string `json:"installed_on"`
		}
		Model            struct{ Manufacturer, Family, Kind string } `json:"equipment_model"`
		ManualCount      int                                         `json:"available_manual_count"`
		ManualNotice     string                                      `json:"manual_notice"`
		FaultIndexNotice string                                      `json:"fault_index_notice"`
		History          []struct {
			ID        string `json:"job_id"`
			Fault     string `json:"reported_fault"`
			RootCause string `json:"root_cause"`
			Action    string
			Outcome   string
		} `json:"recent_jobs"`
		Codes []struct{ Code, Meaning string } `json:"fault_codes"`
	}
	if err := json.Unmarshal([]byte(got.PromptContext), &frozen); err != nil {
		t.Fatal(err)
	}
	if frozen.Source != "session_start" || frozen.UnitSystem != "imperial" || frozen.Nameplate.Manufacturer != "Synthetic" ||
		frozen.Nameplate.Model != "DD-Test" || frozen.Nameplate.Refrigerant != "R-410A" || frozen.Nameplate.Voltage != "230 V" ||
		frozen.Nameplate.Serial != "SERIAL-1" || frozen.Nameplate.InstalledOn != "2020-02-03" ||
		frozen.Model.Manufacturer != "Synthetic catalogue" || frozen.Model.Family != "Original family" || frozen.Model.Kind != "rooftop" {
		t.Fatalf("frozen asset and model = %s", got.PromptContext[:min(300, len(got.PromptContext))])
	}
	if frozen.ManualCount != 1 || frozen.ManualNotice != "" || len(frozen.Codes) != 150 || frozen.FaultIndexNotice != "use lookup_fault_code" {
		t.Fatalf("frozen library = %d manuals (%q), %d codes (%q)", frozen.ManualCount, frozen.ManualNotice, len(frozen.Codes), frozen.FaultIndexNotice)
	}
	for index, code := range frozen.Codes {
		if code.Code != fmt.Sprintf("Z%03d", index+1) || len(code.Meaning) != 120 {
			t.Fatalf("code %d = %+v", index, code)
		}
	}
	if len(frozen.History) != 5 {
		t.Fatalf("history = %+v", frozen.History)
	}
	latest := frozen.History[0]
	if latest.ID != f.job || len(latest.Fault) != 240 || latest.RootCause != "Old supported cause" ||
		latest.Action != "Old action" || latest.Outcome != "held" {
		t.Fatalf("newest prior job = %+v", latest)
	}
	for index, prior := range frozen.History[1:] {
		if prior.Fault != fmt.Sprintf("Earlier %d", index+2) {
			t.Fatalf("prior job %d = %+v", index+2, prior)
		}
	}

	runSQL(t, ctx, db, "UPDATE sessions SET pending_step_lease_until=now()-interval '1 second' WHERE id=$1", sessionID.String())
	restarted := store.NewSessions(pool)
	lease, err := restarted.Claim(ctx, tenant, sessionID)
	if err != nil || lease == nil || lease.AttemptID == start.Lease.AttemptID {
		t.Fatalf("claim = %+v, %v", lease, err)
	}
	again, err := restarted.Generation(ctx, tenant, sessionID, *lease)
	if err != nil || again.PromptContext != got.PromptContext {
		t.Fatalf("reclaimed context changed = %t, error = %v", again.PromptContext != got.PromptContext, err)
	}
}

// Failed, empty, mismatched and unfinished pages each have a code that would
// displace an expected row if it were eligible.
func addIneligibleSessionManuals(t *testing.T, db *pgx.Conn, f serviceFixture, model, otherModel string) {
	t.Helper()
	ctx := t.Context()
	runSQL(t, ctx, db, `WITH new_docs AS (
		INSERT INTO documents(id,tenant_id,title,kind,blob_key,sha256,status,failure_reason,uploaded_by)
		SELECT uuidv7(),d.tenant_id,v.title,'service',d.blob_key,decode(repeat(v.digest,32),'hex'),v.status,
		  CASE WHEN v.status='failed' THEN 'Synthetic failure' END,d.uploaded_by
		FROM documents d CROSS JOIN (VALUES ('FAILED','12','failed'),('EMPTY','13','processing'),('MISMATCH','14','ready')) v(title,digest,status)
		WHERE d.id=$1 RETURNING id,tenant_id,title
	), links AS (
		INSERT INTO document_models(tenant_id,document_id,equipment_model_id)
		SELECT tenant_id,id,CASE WHEN title='MISMATCH' THEN $3::uuid ELSE $2::uuid END FROM new_docs
	), new_pages AS (
		INSERT INTO pages(tenant_id,document_id,number,status,image_key,text,text_source,kind)
		SELECT tenant_id,id,1,CASE WHEN title='EMPTY' THEN 'pending' ELSE 'done' END,
		  'synthetic','Synthetic table','pdf','fault_table' FROM new_docs
		UNION ALL SELECT $4::uuid,$1::uuid,2,'pending',NULL,NULL,NULL,NULL
		RETURNING id,tenant_id,document_id
	)
	INSERT INTO fault_codes(tenant_id,document_id,page_id,code,meaning)
	SELECT tenant_id,document_id,id,'A-INELIGIBLE','Ineligible code' FROM new_pages`, f.doc, model, otherModel, f.tenant)
}

func TestLegacySessionFreezesAvailableContextOnFirstGeneration(t *testing.T) {
	pg := testkit.StartPostgres(t)
	ctx := t.Context()
	if _, err := testMigrationProvider(t, pg.OwnerDSN).UpTo(ctx, 88); err != nil {
		t.Fatal(err)
	}
	db := connectOwner(t, ctx, pg.OwnerDSN)
	f := seedServiceFixture(t, ctx, db, "Legacy session")
	foreign := seedServiceFixture(t, ctx, db, "Other tenant")
	if err := store.MigrateUp(ctx, pg.OwnerDSN); err != nil {
		t.Fatal(err)
	}
	pool, err := store.OpenPool(ctx, pg.AppDSN, 0, 4)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	tenant, _ := domain.ParseTenantID(f.tenant)
	foreignTenant, _ := domain.ParseTenantID(foreign.tenant)
	user, _ := domain.ParseUserID(f.user)
	id, _ := domain.ParseSessionID(f.session)
	sessions := store.NewSessions(pool)
	if _, err := sessions.Get(ctx, auth.Principal{TenantID: tenant, UserID: user, Role: auth.Tech}, id); err != nil {
		t.Fatal(err)
	}
	if _, err := store.RebuildSessionStates(ctx, pg.OwnerDSN, domain.StateVersion, 1); err != nil {
		t.Fatal(err)
	}
	var count int
	if err := db.QueryRow(ctx, "SELECT count(*) FROM session_prompt_contexts").Scan(&count); err != nil || count != 0 {
		t.Fatalf("snapshot count before generation = %d, %v", count, err)
	}
	runSQL(t, ctx, db, "UPDATE sessions SET pending_step_lease_until=now()-interval '1 second' WHERE id=$1", f.session)
	lease, err := sessions.Claim(ctx, tenant, id)
	if err != nil || lease == nil {
		t.Fatalf("claim = %+v, %v", lease, err)
	}
	if _, err := sessions.Generation(ctx, foreignTenant, id, *lease); !errors.Is(err, domain.ErrNotFound) {
		t.Fatalf("foreign generation = %v", err)
	}
	runSQL(t, ctx, db, "UPDATE assets SET model_text='Known at first generation' WHERE id=$1", f.asset)
	var workers sync.WaitGroup
	var got [2]store.SessionGeneration
	var generationErr [2]error
	start := make(chan struct{})
	for i := range got {
		workers.Go(func() {
			<-start
			got[i], generationErr[i] = sessions.Generation(ctx, tenant, id, *lease)
		})
	}
	close(start)
	workers.Wait()
	for i, err := range generationErr {
		if err != nil || got[i].ModelID != nil ||
			got[i].PromptContext != got[0].PromptContext {
			t.Fatalf("legacy generation %d = %+v, %v", i, got[i], err)
		}
	}
	for _, want := range []string{`"source":"legacy_first_generation"`, `"model":"Known at first generation"`, `"available_manual_count":0`, `"manual_notice":"No manuals available"`,
		`"fault_codes":[]`, `"recent_jobs":[]`, `"equipment_model":null`} {
		if !strings.Contains(got[0].PromptContext, want) {
			t.Errorf("legacy context = %s; missing %s", got[0].PromptContext, want)
		}
	}
	runSQL(t, ctx, db, "UPDATE assets SET model_text='Changed again' WHERE id=$1", f.asset)
	after, err := sessions.Generation(ctx, tenant, id, *lease)
	if err != nil || after.PromptContext != got[0].PromptContext {
		t.Fatalf("legacy context changed = %t, error = %v", after.PromptContext != got[0].PromptContext, err)
	}
	// This snapshot describes the first generation, not the original unit.
	runSQL(t, ctx, db, "UPDATE sessions SET last_activity_at=now()-interval '8 days' WHERE id=$1", f.session)
	if err := sessions.AbandonIdle(ctx, tenant, id); err != nil {
		t.Fatal(err)
	}
	ended, err := sessions.Get(ctx, auth.Principal{TenantID: tenant, UserID: user, Role: auth.Tech}, id)
	if err != nil || ended.Status != domain.SessionAbandoned || ended.EquipmentAtStart != nil {
		t.Fatalf("legacy diagnosis returned equipment at start = %+v, error = %v", ended.EquipmentAtStart, err)
	}
	if err := store.WithTenantTx(ctx, pool, foreign.tenant, func(tx pgx.Tx) error {
		var count int
		var change bool
		if err := tx.QueryRow(ctx, `SELECT count(*),has_table_privilege('session_prompt_contexts','UPDATE,DELETE')
			FROM session_prompt_contexts`).Scan(&count, &change); err != nil {
			return err
		}
		if count != 0 || change {
			t.Errorf("foreign runtime can see %d snapshots or edit them = %t", count, change)
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
}
