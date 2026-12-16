package store_test

import (
	"crypto/sha256"
	"errors"
	"fmt"
	"slices"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/nyashahama/ductdelta-app/internal/app"
	"github.com/nyashahama/ductdelta-app/internal/auth"
	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/store"
	"github.com/nyashahama/ductdelta-app/internal/testkit"
	"github.com/riverqueue/river"
)

func TestAssetImportPreviewMatchesApplySerialRelease(t *testing.T) {
	ctx := t.Context()
	cluster := testkit.StartPostgres(t)
	if err := store.MigrateUp(ctx, cluster.OwnerDSN); err != nil {
		t.Fatal(err)
	}
	owner := connectOwner(t, ctx, cluster.OwnerDSN)
	tenant, user, other := uuidText(t, ctx, owner), uuidText(t, ctx, owner), uuidText(t, ctx, owner)
	runSQL(t, ctx, owner, `INSERT INTO tenants(id,name) VALUES ($1,'Import tenant'),($2,'Other tenant')`, tenant, other)
	runSQL(t, ctx, owner, `INSERT INTO users(id,tenant_id,name,email,role) VALUES ($1,$2,'Admin','import-preview@example.test','admin')`, user, tenant)
	runSQL(t, ctx, owner, `INSERT INTO sites(id,tenant_id,name,external_ref) VALUES (uuidv7(),$1,'Plant','site'),(uuidv7(),$2,'Other plant','site')`, tenant, other)
	runSQL(t, ctx, owner, `INSERT INTO assets(id,tenant_id,site_id,manufacturer_text,model_text,serial,external_ref)
		SELECT uuidv7(),tenant_id,id,'Synthetic','RTU','S','asset-a' FROM sites WHERE tenant_id=$1`, other)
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
	const header = "external_ref,site_external_ref,manufacturer,model,serial\n"
	const release = "asset-a,site,Synthetic,RTU,T\nasset-b,site,synthetic,RTU,S\n"
	var missing strings.Builder
	for n := 0; n < 12; n++ {
		fmt.Fprintf(&missing, "unit-%d,site,Synthetic,RTU,\n", n)
	}
	type result struct{ created, updated, rejected int }
	for _, scenario := range []struct {
		name, rows string
		want       result
		retry      bool
		legacy     bool
		failed     bool
		noSerial   []int
	}{
		{name: "release", rows: release, want: result{created: 1, updated: 1}},
		{name: "sample capped", rows: missing.String(), want: result{created: 12}, noSerial: []int{2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13}},
		{name: "clear serial", rows: "asset-a,site,Synthetic,RTU,\nasset-b,site,synthetic,RTU,S\n", want: result{created: 1, updated: 1}, noSerial: []int{2}},
		{name: "new without serial", rows: "asset-b,site,Synthetic,RTU,\nasset-c,wrong,Synthetic,RTU,\nasset-d,site,Synthetic,RTU,\n", want: result{created: 2, rejected: 1}, noSerial: []int{2, 4}},
		{name: "rejected release", rows: "asset-a,missing,Synthetic,RTU,T\nasset-b,site,synthetic,RTU,S\n", want: result{rejected: 2}},
		{name: "resume at batch boundary", want: result{created: 2, updated: 1, rejected: 499}, retry: true, noSerial: []int{2}},
		{name: "resume legacy preview", want: result{created: 1, updated: 1, rejected: 500}, legacy: true},
		{name: "final failure clears projection", retry: true, failed: true},
	} {
		t.Run(scenario.name, func(t *testing.T) {
			runSQL(t, ctx, owner, `DELETE FROM assets WHERE tenant_id=$1`, tenant)
			runSQL(t, ctx, owner, `INSERT INTO assets(id,tenant_id,site_id,manufacturer_text,model_text,serial,external_ref)
				SELECT uuidv7(),tenant_id,id,'Synthetic','RTU','S','asset-a' FROM sites WHERE tenant_id=$1`, tenant)
			csv := header + scenario.rows
			if scenario.retry || scenario.legacy {
				csv = header + strings.Repeat("invalid,site,Synthetic,,\n", 499) + release + "invalid,site,Synthetic,,\n"
				if len(scenario.noSerial) > 0 {
					csv = strings.Replace(csv, "invalid,site,Synthetic,,", "new-one,site,Synthetic,RTU,", 1)
				}
			}
			key := "t/" + tenant + "/uploads/" + uuidText(t, ctx, owner)
			runSQL(t, ctx, owner, `INSERT INTO uploads(key,tenant_id,kind,content_type,bytes,uploaded_by)
				VALUES($1,$2,'import','text/csv',$3,$4)`, key, tenant, len(csv), user)
			if err := objects.Put(ctx, key, "text/csv", []byte(csv)); err != nil {
				t.Fatal(err)
			}
			create := func(mode string) domain.ImportJob {
				t.Helper()
				id, _ := domain.ParseImportID(uuidText(t, ctx, owner))
				if _, err := repo.CreateImport(ctx, principal, domain.ImportRequest{ID: id, Kind: "assets", Mode: mode, FileKey: domain.UploadKey(key)}, "serial-preview-test"); err != nil {
					t.Fatal(err)
				}
				return domain.ImportJob{TenantID: tenantID, ImportID: id}
			}
			read := func(job domain.ImportJob, wantStatus string, wantProcessed int) result {
				t.Helper()
				var got result
				var status string
				var processed int
				if err := owner.QueryRow(ctx, `SELECT status,rows_processed,rows_created,rows_updated,rows_rejected FROM imports WHERE id=$1`,
					job.ImportID.String()).Scan(&status, &processed, &got.created, &got.updated, &got.rejected); err != nil || status != wantStatus || processed != wantProcessed {
					t.Fatalf("status = %q, processed = %d, want %q and %d, err = %v", status, processed, wantStatus, wantProcessed, err)
				}
				return got
			}
			preview := create("dry_run")
			assertProjectionCount := func(want int) {
				t.Helper()
				var count int
				if err := owner.QueryRow(ctx, `SELECT count(*) FROM import_asset_preview_changes WHERE import_id=$1`, preview.ImportID.String()).Scan(&count); err != nil || count != want {
					t.Fatalf("preview has %d projected rows, want %d, err = %v", count, want, err)
				}
			}
			if scenario.legacy {
				// The previous worker could complete a dry run with an approved digest but wrong counts.
				digest := sha256.Sum256([]byte(csv))
				old := create("dry_run")
				runSQL(t, ctx, owner, `UPDATE imports SET status='done',source_sha256=$2,finished_at=now(),rows_processed=502,rows_total=502,
					rows_created=0,rows_updated=1,rows_rejected=501 WHERE id=$1`, old.ImportID.String(), digest[:])
				id, _ := domain.ParseImportID(uuidText(t, ctx, owner))
				if _, err := repo.CreateImport(ctx, principal, domain.ImportRequest{ID: id, Kind: "assets", Mode: "apply", FileKey: domain.UploadKey(key)}, "legacy-preview"); !errors.Is(err, domain.ErrConflict) {
					t.Errorf("legacy completed preview should need a fresh dry run, got %v", err)
				}
				// Simulate the previous server's insert during the rolling deployment.
				err := store.WithTenantTx(ctx, pool, tenant, func(tx pgx.Tx) error {
					_, err := tx.Exec(ctx, `INSERT INTO imports(id,tenant_id,kind,file_key,mode,requested_by,source_sha256)
						VALUES(uuidv7(),$1,'assets',$2,'apply',$3,$4)`, tenant, key, user, digest[:])
					return err
				})
				if problem, ok := errors.AsType[*pgconn.PgError](err); !ok || problem.ConstraintName != "imports_asset_preview_required" {
					t.Errorf("legacy server should be unable to create an apply, got %v", err)
				}
				// A legacy worker counted the release in a committed batch without projecting it.
				runSQL(t, ctx, owner, `UPDATE imports SET status='running',rows_processed=500,rows_total=500,
					rows_created=0,rows_updated=1,rows_rejected=499 WHERE id=$1`, preview.ImportID.String())
				runSQL(t, ctx, owner, `INSERT INTO import_rejections(tenant_id,import_id,row_number,fields,reason)
					VALUES($1,$2,2,ARRAY['legacy'],'old result')`, tenant, preview.ImportID.String())
			}
			if scenario.retry {
				// Fail after the first batch commits and the second batch projects the reclaimed serial.
				runSQL(t, ctx, owner, `ALTER TABLE import_rejections ADD CONSTRAINT synthetic_retry CHECK (row_number <> 503) NOT VALID`)
				if err := worker.RunImport(ctx, preview, scenario.failed); err == nil {
					t.Fatal("expected the second batch to fail")
				}
				runSQL(t, ctx, owner, `ALTER TABLE import_rejections DROP CONSTRAINT synthetic_retry`)
				if scenario.failed {
					read(preview, "failed", 500)
					assertProjectionCount(0)
					return
				}
				if got := read(preview, "running", 500); got != (result{created: 1, updated: 1, rejected: 498}) {
					t.Fatalf("first batch = %+v", got)
				}
				assertProjectionCount(1)
				var visible int
				err := store.WithTenantTx(ctx, pool, other, func(tx pgx.Tx) error {
					return tx.QueryRow(ctx, `SELECT count(*) FROM import_asset_preview_changes WHERE import_id=$1`, preview.ImportID.String()).Scan(&visible)
				})
				if err != nil || visible != 0 {
					t.Fatalf("other tenant can see %d projected rows, err = %v", visible, err)
				}
				// An old worker cannot advance counts while omitting this preview's checkpoint.
				if _, err := owner.Exec(ctx, `UPDATE imports SET rows_processed=501 WHERE id=$1`, preview.ImportID.String()); err == nil {
					t.Fatal("legacy progress update advanced a checkpointed preview")
				}
				if _, err := owner.Exec(ctx, `UPDATE imports SET status='done',finished_at=now() WHERE id=$1`, preview.ImportID.String()); err == nil {
					t.Fatal("legacy completion approved an unfinished checkpointed preview")
				}
			}
			if err := worker.RunImport(ctx, preview, false); err != nil {
				t.Fatal(err)
			}
			assertProjectionCount(0)
			var assets string
			if err := owner.QueryRow(ctx, `SELECT string_agg(external_ref||':'||serial,',' ORDER BY external_ref)
				FROM assets WHERE tenant_id=$1`, tenant).Scan(&assets); err != nil || assets != "asset-a:S" {
				t.Fatalf("dry run asset state = %q, err = %v", assets, err)
			}
			rows := strings.Count(csv, "\n") - 1
			predicted := read(preview, "done", rows)
			apply := create("apply")
			if err := worker.RunImport(ctx, apply, false); err != nil {
				t.Fatal(err)
			}
			if applied := read(apply, "done", rows); predicted != scenario.want || applied != scenario.want {
				t.Errorf("preview = %+v, apply = %+v, want both %+v", predicted, applied, scenario.want)
			}
			for _, job := range []domain.ImportJob{preview, apply} {
				record, err := repo.Import(ctx, tenantID, job.ImportID)
				sample := scenario.noSerial[:min(8, len(scenario.noSerial))]
				if err != nil || record.WithoutSerial == nil || *record.WithoutSerial != len(scenario.noSerial) || !slices.Equal(record.MissingSerialRows, sample) {
					t.Fatalf("serial warnings = %v count %v, err = %v", record.MissingSerialRows, record.WithoutSerial, err)
				}
			}
			if scenario.want.rejected != 0 {
				report := func(job domain.ImportJob) string {
					return string(objects.contents("t/" + tenant + "/imports/" + job.ImportID.String() + "_errors.csv"))
				}
				if report(preview) == "" || report(preview) != report(apply) {
					t.Error("preview and apply rejection reports differ")
				}
				if scenario.name == "rejected release" && !strings.Contains(report(preview), "Serial is already assigned to another asset.") {
					t.Error("expected the original owner to retain its serial")
				}
			}
			replay := create("apply")
			if err := worker.RunImport(ctx, replay, false); err != nil {
				t.Fatal(err)
			}
			if got := read(replay, "done", rows); got.created != 0 || got.updated != 0 {
				t.Errorf("unchanged re-import had changes: %+v", got)
			}
			record, err := repo.Import(ctx, tenantID, replay.ImportID)
			if err != nil || record.WithoutSerial == nil || *record.WithoutSerial != 0 || len(record.MissingSerialRows) > 0 {
				t.Errorf("unchanged records incorrectly flagged as new changes: %+v, %v", record, err)
			}
		})
	}
}
