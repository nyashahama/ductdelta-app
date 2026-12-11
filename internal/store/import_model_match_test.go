package store_test

import (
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
	csv := "external_ref,site_external_ref,manufacturer,model\n" +
		"specific,site,Synthetic,48tcx-123\n" + // lower case as typed on many work orders
		"suffix-only,site,Synthetic,50TC\n"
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
	var matched string
	if err := owner.QueryRow(ctx, `SELECT string_agg(a.external_ref||':'||coalesce(e.family,'none'),',' ORDER BY a.external_ref)
		FROM assets a LEFT JOIN equipment_models e ON e.id=a.equipment_model_id WHERE a.tenant_id=$1`, tenant).Scan(&matched); err != nil {
		t.Fatal(err)
	}
	if matched != "specific:Specific,suffix-only:none" {
		t.Fatalf("imported matches = %q", matched)
	}
}
