package store_test

import (
	"errors"
	"strings"
	"testing"

	"github.com/nyashahama/ductdelta-app/internal/app"
	"github.com/nyashahama/ductdelta-app/internal/auth"
	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/store"
	"github.com/nyashahama/ductdelta-app/internal/testkit"
	"github.com/riverqueue/river"
)

// CSV imports must pick the same catalogue model as a hand-entered asset: the
// longest pattern matching from the start of the model number.
func TestAssetImportMatchesModelsLikeAssetEntry(t *testing.T) {
	ctx := t.Context()
	cluster := testkit.StartPostgres(t)
	if err := store.MigrateUp(ctx, cluster.OwnerDSN); err != nil {
		t.Fatal(err)
	}
	owner := connectOwner(t, ctx, cluster.OwnerDSN)
	tenant, user := uuidText(t, ctx, owner), uuidText(t, ctx, owner)
	runSQL(t, ctx, owner, `INSERT INTO tenants(id,name) VALUES ($1,'Import tenant')`, tenant)
	runSQL(t, ctx, owner, `INSERT INTO users(id,tenant_id,name,email,role) VALUES ($1,$2,'Admin','import-match@example.test','admin')`, user, tenant)
	runSQL(t, ctx, owner, `INSERT INTO sites(id,tenant_id,name,external_ref) VALUES (uuidv7(),$1,'Plant','site')`, tenant)
	// Lower IDs first: the broad family, then a pattern that only matches mid-string.
	runSQL(t, ctx, owner, `INSERT INTO manufacturers(name) VALUES ('Synthetic')`)
	runSQL(t, ctx, owner, `INSERT INTO equipment_models(id,manufacturer_id,family,model_pattern,kind)
		SELECT '01999724-7596-7707-8a20-fd53f31d5e01'::uuid,id,'Broad','^48','rooftop' FROM manufacturers
		UNION ALL SELECT '01999724-7596-7707-8a20-fd53f31d5e02'::uuid,id,'Suffix','TC','rooftop' FROM manufacturers
		UNION ALL SELECT '01999724-7596-7707-8a20-fd53f31d5e03'::uuid,id,'Specific','^48TC','rooftop' FROM manufacturers`)

	tenantID, _ := domain.ParseTenantID(tenant)
	userID, _ := domain.ParseUserID(user)
	principal := auth.Principal{TenantID: tenantID, UserID: userID, Role: auth.Admin}
	pool, err := store.OpenPool(ctx, cluster.AppDSN, 0, 3)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	queue, err := store.NewJobClient(pool, &river.Config{})
	if err != nil {
		t.Fatal(err)
	}
	repo := store.NewTenantData(pool, queue)
	objects := &tenantDataObjects{data: make(map[string]dataObject)}
	worker := app.NewTenantDataWorker(repo, objects)
	field := app.NewField(store.NewField(pool))
	privateID, _ := domain.ParseEquipmentModelID(uuidText(t, ctx, owner))
	privateModel := domain.EquipmentModelInput{EquipmentModel: domain.EquipmentModel{ID: privateID, Manufacturer: "Synthetic", Family: "Company", Kind: "rooftop"}, ModelPattern: "^Q1"}
	if _, _, err := field.CreateEquipmentModel(ctx, principal, privateModel); err != nil {
		t.Fatal(err)
	}
	csv := "external_ref,site_external_ref,manufacturer,model\n" +
		"specific,site,Synthetic,48tcx-123\n" + // lower case as typed on many work orders
		"suffix-only,site,Synthetic,50TC\n" +
		"unit,site,Synthetic,Q1-100\n"
	importUnits := func() {
		t.Helper()
		key := "t/" + tenant + "/uploads/" + uuidText(t, ctx, owner)
		runSQL(t, ctx, owner, `INSERT INTO uploads(key,tenant_id,kind,content_type,bytes,uploaded_by)
		VALUES($1,$2,'import','text/csv',$3,$4)`, key, tenant, len(csv), user)
		if err := objects.Put(ctx, key, "text/csv", []byte(csv)); err != nil {
			t.Fatal(err)
		}
		for _, mode := range []string{"dry_run", "apply"} {
			id, _ := domain.ParseImportID(uuidText(t, ctx, owner))
			if _, err := repo.CreateImport(ctx, principal, domain.ImportRequest{ID: id, Kind: "assets", Mode: mode, FileKey: domain.UploadKey(key)}, "model-match"); err != nil {
				t.Fatal(err)
			}
			if err := worker.RunImport(ctx, domain.ImportJob{TenantID: tenantID, ImportID: id}, false); err != nil {
				t.Fatal(err)
			}
		}
	}
	importUnits()
	var matched string
	if err := owner.QueryRow(ctx, `SELECT string_agg(a.external_ref||':'||coalesce(e.family,'none'),',' ORDER BY a.external_ref)
		FROM assets a LEFT JOIN equipment_models e ON e.id=a.equipment_model_id WHERE a.tenant_id=$1`, tenant).Scan(&matched); err != nil {
		t.Fatal(err)
	}
	if matched != "specific:Specific,suffix-only:none,unit:Company" {
		t.Fatalf("imported matches = %q", matched)
	}

	manual := uuidText(t, ctx, owner)
	pdf := "t/" + tenant + "/uploads/" + uuidText(t, ctx, owner)
	runSQL(t, ctx, owner, `INSERT INTO uploads(key,tenant_id,kind,content_type,bytes,uploaded_by,sha256,referenced_at)
	 VALUES($1,$2,'manual','application/pdf',100,$3,decode(repeat('11',32),'hex'),now())`, pdf, tenant, user)
	runSQL(t, ctx, owner, `INSERT INTO documents(id,tenant_id,title,kind,blob_key,sha256,status,uploaded_by)
	 VALUES($1,$2,'Synthetic manual','service',$3,decode(repeat('11',32),'hex'),'ready',$4)`, manual, tenant, pdf, user)
	runSQL(t, ctx, owner, `INSERT INTO document_models(tenant_id,document_id,equipment_model_id) VALUES($1,$2,$3)`, tenant, manual, privateID.String())
	assets, err := field.Assets(ctx, principal, domain.AssetFilter{Query: "Q1-100", Limit: 1})
	if err != nil || len(assets) != 1 || !assets[0].HasManuals {
		t.Fatalf("imported company unit = %+v %v", assets, err)
	}
	gaps, err := field.OfficeSetup(ctx, principal, domain.AssetID{}, true)
	if err != nil || len(gaps.Units) != 2 || gaps.Manuals != 1 {
		t.Fatalf("missing coverage = %+v %v", gaps, err)
	}
	runSQL(t, ctx, owner, "UPDATE documents SET status='ready_with_gaps' WHERE id=$1", manual)
	gaps, err = field.OfficeSetup(ctx, principal, domain.AssetID{}, true)
	if err != nil || len(gaps.Units) != 3 || gaps.Partial != 1 {
		t.Fatalf("partial coverage = %+v %v", gaps, err)
	}

	// A later CSV refresh must preserve a deliberate choice among matches.
	units, err := field.Assets(ctx, principal, domain.AssetFilter{Query: "48tcx-123", Limit: 1})
	if err != nil || len(units) != 1 {
		t.Fatalf("before refresh = %+v %v", units, err)
	}
	broad, _ := domain.ParseEquipmentModelID("01999724-7596-7707-8a20-fd53f31d5e01")
	if _, err := field.UpdateAsset(ctx, principal, domain.AssetUpdate{ID: units[0].ID, Version: units[0].Version, EquipmentModelID: domain.FieldChange[domain.EquipmentModelID]{Present: true, Value: &broad}}); err != nil {
		t.Fatal(err)
	}
	importUnits()
	unit, err := field.Asset(ctx, principal, units[0].ID)
	if err != nil || unit.EquipmentModelID == nil || *unit.EquipmentModelID != broad {
		t.Fatalf("refresh replaced selected model = %+v %v", unit, err)
	}

	csv = strings.Replace(csv, "48tcx-123", "48TCX-123", 1)
	importUnits()
	unit, err = field.Asset(ctx, principal, units[0].ID)
	if err != nil || unit.EquipmentModelID == nil || *unit.EquipmentModelID != broad {
		t.Fatalf("case-only refresh replaced selected model = %+v %v", unit, err)
	}
	csv = strings.Replace(csv, "48TCX-123", "Q1-200", 1)
	importUnits()
	unit, err = field.Asset(ctx, principal, units[0].ID)
	if err != nil || unit.EquipmentModelID == nil || *unit.EquipmentModelID != privateID || !unit.HasManuals {
		t.Fatalf("changed nameplate = %+v %v", unit, err)
	}

	// A correction in Assets must not leave the old family's manual on
	// the job. No matching family is better than an unrelated one.
	corrected := "Unlisted"
	edit := domain.AssetUpdate{ID: unit.ID, Version: unit.Version, ModelText: &corrected}
	if _, err := field.UpdateAsset(ctx, principal, edit); err != nil {
		t.Fatal(err)
	}
	unit, err = field.Asset(ctx, principal, unit.ID)
	if err != nil || unit.EquipmentModelID != nil || unit.HasManuals {
		t.Fatalf("old manual survived a model correction: %+v, %v", unit, err)
	}
	corrected = "48tcx-234"
	edit.Version = unit.Version
	linked, err := field.UpdateAsset(ctx, principal, edit)
	if err != nil || linked.EquipmentModelID == nil || linked.EquipmentModelID.String() != "01999724-7596-7707-8a20-fd53f31d5e03" {
		t.Fatalf("corrected model must match the most specific family: %+v, %v", linked, err)
	}
	edit = domain.AssetUpdate{ID: unit.ID, Version: linked.Version, EquipmentModelID: domain.FieldChange[domain.EquipmentModelID]{Present: true, Value: &privateID}}
	if _, err := field.UpdateAsset(ctx, principal, edit); !errors.Is(err, domain.ErrValidation) {
		t.Fatalf("accepted an unrelated family on edit: %v", err)
	}
	newUnit := domain.AssetInput{
		ID: mustAssetID(t, uuidText(t, ctx, owner)), SiteID: unit.SiteID,
		ManufacturerText: "Another make", ModelText: "Q1-200", EquipmentModelID: &privateID,
	}
	if _, _, err := field.CreateAsset(ctx, principal, newUnit); !errors.Is(err, domain.ErrValidation) {
		t.Fatalf("accepted another manufacturer's family on creation: %v", err)
	}
}
