package store_test

import (
	"bytes"
	"crypto/sha256"
	"errors"
	"fmt"
	"testing"

	"github.com/nyashahama/ductdelta-app/internal/app"
	"github.com/nyashahama/ductdelta-app/internal/auth"
	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/store"
	"github.com/nyashahama/ductdelta-app/internal/testkit"
	"github.com/riverqueue/river"
)

func TestImportRetryKeepsTheApprovedCSV(t *testing.T) {
	ctx := t.Context()
	cluster := testkit.StartPostgres(t)
	migrations := testMigrationProvider(t, cluster.OwnerDSN)
	if _, err := migrations.UpTo(ctx, 86); err != nil {
		t.Fatal(err)
	}
	owner := connectOwner(t, ctx, cluster.OwnerDSN)
	tenant, _ := domain.ParseTenantID(uuidText(t, ctx, owner))
	user, _ := domain.ParseUserID(uuidText(t, ctx, owner))
	principal := auth.Principal{TenantID: tenant, UserID: user, Role: auth.Admin}
	runSQL(t, ctx, owner, "INSERT INTO tenants(id,name) VALUES ($1,'Synthetic import')", tenant.String())
	runSQL(t, ctx, owner, "INSERT INTO users(id,tenant_id,name,email,role) VALUES ($1,$2,'Admin','import@example.test','admin')", user.String(), tenant.String())
	var csv bytes.Buffer
	csv.WriteString("external_ref,name\n")
	for i := 1; i <= 501; i++ {
		fmt.Fprintf(&csv, "s-%d,Site A\n", i)
	}
	objects := &tenantDataObjects{data: make(map[string]dataObject)}
	upload := func(contents, digest []byte) string {
		t.Helper()
		key := "t/" + tenant.String() + "/uploads/" + uuidText(t, ctx, owner)
		runSQL(t, ctx, owner, `INSERT INTO uploads(key,tenant_id,kind,content_type,bytes,uploaded_by,sha256)
			VALUES ($1,$2,'import','text/csv',$3,$4,$5)`, key, tenant.String(), len(contents), user.String(), digest)
		if err := objects.Put(ctx, key, "text/csv", contents); err != nil {
			t.Fatal(err)
		}
		return key
	}
	unsignedKey := upload(csv.Bytes(), nil)
	declared := sha256.Sum256(csv.Bytes())
	checkedKey := upload(csv.Bytes(), declared[:])
	// Version 86 recorded dry runs with and without client checksums.
	legacyPreview := func(key string) {
		runSQL(t, ctx, owner, `INSERT INTO imports(id,tenant_id,kind,file_key,mode,status,requested_by,finished_at)
			VALUES (uuidv7(),$1,'sites',$2,'dry_run','done',$3,now())`, tenant.String(), key, user.String())
	}
	legacyPreview(unsignedKey)
	legacyPreview(checkedKey)
	if err := store.MigrateUp(ctx, cluster.OwnerDSN); err != nil {
		t.Fatal(err)
	}
	pool, err := store.OpenPool(ctx, cluster.AppDSN, 0, 3)
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	queue, err := store.NewJobClient(pool, &river.Config{})
	if err != nil {
		t.Fatal(err)
	}
	repo := store.NewTenantData(pool, queue)
	worker := app.NewTenantDataWorker(repo, objects)
	requestImport := func(key, mode string) (domain.ImportJob, error) {
		t.Helper()
		id, _ := domain.ParseImportID(uuidText(t, ctx, owner))
		_, err := repo.CreateImport(ctx, principal, domain.ImportRequest{ID: id, Kind: "sites", Mode: mode, FileKey: domain.UploadKey(key)}, "source-test")
		return domain.ImportJob{TenantID: tenant, ImportID: id}, err
	}
	create := func(key, mode string) domain.ImportJob {
		t.Helper()
		job, err := requestImport(key, mode)
		if err != nil {
			t.Fatal(err)
		}
		return job
	}
	if _, err := requestImport(unsignedKey, "apply"); !errors.Is(err, domain.ErrConflict) {
		t.Fatalf("legacy preview without a checksum: %v", err)
	}
	legacy := create(checkedKey, "apply")
	var pinned []byte
	if err := owner.QueryRow(ctx, "SELECT source_sha256 FROM imports WHERE id=$1", legacy.ImportID.String()).Scan(&pinned); err != nil || !bytes.Equal(pinned, declared[:]) {
		t.Fatalf("apply from legacy checksummed preview: pinned=%x err=%v", pinned, err)
	}
	legacyPreview(checkedKey) // An older worker can still finish during rollout.
	if _, err := requestImport(checkedKey, "apply"); err != nil {
		t.Fatalf("older worker's checksummed preview after migration: %v", err)
	}
	if err := worker.RunImport(ctx, create(unsignedKey, "dry_run"), false); err != nil {
		t.Fatal(err)
	}
	if err := owner.QueryRow(ctx, "SELECT sha256 FROM uploads WHERE key=$1", unsignedKey).Scan(&pinned); err != nil || !bytes.Equal(pinned, declared[:]) {
		t.Fatalf("checksum for older workers: pinned=%x err=%v", pinned, err)
	}
	apply := create(unsignedKey, "apply")
	runSQL(t, ctx, owner, "ALTER TABLE sites ADD CONSTRAINT synthetic_second_batch CHECK (external_ref <> 's-501')")
	if err := worker.RunImport(ctx, apply, false); err == nil || errors.Is(err, app.ErrInvalidImportFile) {
		t.Fatalf("expected a transient second-batch failure: %v", err)
	}
	runSQL(t, ctx, owner, "ALTER TABLE sites DROP CONSTRAINT synthetic_second_batch")
	changed := bytes.Replace(csv.Bytes(), []byte("s-501,Site A"), []byte("s-501,Site B"), 1)
	if err := objects.Put(ctx, unsignedKey, "text/csv", changed); err != nil {
		t.Fatal(err)
	}
	if err := worker.RunImport(ctx, create(unsignedKey, "dry_run"), false); !errors.Is(err, app.ErrInvalidImportFile) {
		t.Fatalf("a new dry run replaced the digest of an existing upload: %v", err)
	}
	if err := worker.RunImport(ctx, apply, false); !errors.Is(err, app.ErrInvalidImportFile) {
		t.Fatalf("resumed apply used a different CSV: %v", err)
	}
	var status string
	var processed, sites int
	if err := owner.QueryRow(ctx, `SELECT status,rows_processed,(SELECT count(*) FROM sites WHERE tenant_id=$2)
		FROM imports WHERE id=$1`, apply.ImportID.String(), tenant.String()).Scan(&status, &processed, &sites); err != nil || status != "failed" || processed != 500 || sites != 500 {
		t.Fatalf("after retry: status=%s processed=%d sites=%d err=%v", status, processed, sites, err)
	}
	newKey := upload(changed, nil)
	if err := worker.RunImport(ctx, create(newKey, "dry_run"), false); err != nil {
		t.Fatal(err)
	}
	next := create(newKey, "apply")
	if err := worker.RunImport(ctx, next, false); err != nil {
		t.Fatal(err)
	}
	var name string
	var created, updated int
	if err := owner.QueryRow(ctx, `SELECT i.rows_created,i.rows_updated,s.name FROM imports i JOIN sites s ON s.tenant_id=i.tenant_id
		WHERE i.id=$1 AND s.external_ref='s-501'`, next.ImportID.String()).Scan(&created, &updated, &name); err != nil || created != 1 || updated != 0 || name != "Site B" {
		t.Fatalf("new apply: created=%d updated=%d last site=%q err=%v", created, updated, name, err)
	}
}
