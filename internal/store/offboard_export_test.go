package store_test

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"io"
	"strings"
	"testing"

	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/store"
	"github.com/nyashahama/ductdelta-app/internal/testkit"
	"github.com/riverqueue/river"
)

func TestOffboardingExportHandoff(t *testing.T) {
	ctx := t.Context()
	cluster := testkit.StartPostgres(t)
	if err := store.MigrateUp(ctx, cluster.OwnerDSN); err != nil {
		t.Fatal(err)
	}
	owner := connectOwner(t, ctx, cluster.OwnerDSN)
	key := uuidText(t, ctx, owner)
	other := uuidText(t, ctx, owner)
	user := uuidText(t, ctx, owner)
	runSQL(t, ctx, owner, `INSERT INTO tenants(id,name) VALUES ($1,'Synthetic tenant'),($2,'Other tenant')`, key, other)
	runSQL(t, ctx, owner, `INSERT INTO users(id,tenant_id,name,email,role) VALUES ($1,$2,'Synthetic admin','export@example.test','admin')`, user, key)
	runSQL(t, ctx, owner, `INSERT INTO sites(id,tenant_id,name) VALUES (uuidv7(),$1,'Tenant archive site'),(uuidv7(),$2,'Unrelated tenant site')`, key, other)
	id, _ := domain.ParseTenantID(key)
	const name = "Synthetic tenant"
	const request = "case-26"
	prepare := func() domain.ExportRecord {
		t.Helper()
		record, err := store.PrepareOffboardingExport(ctx, cluster.OwnerDSN, id, name, request)
		if err != nil {
			t.Fatal(err)
		}
		return record
	}
	if _, err := store.PrepareOffboardingExport(ctx, cluster.OwnerDSN, id, name, request); err == nil {
		t.Fatal("prepared a final export while tenant was active")
	}
	if err := store.MarkOffboarding(ctx, cluster.OwnerDSN, id, name, request); err != nil {
		t.Fatal(err)
	}
	runSQL(t, ctx, owner, `INSERT INTO river.river_job(kind,queue,state,args)
		VALUES ('run_import','data','running',jsonb_build_object('tenant_id',$1::text))`, key)
	if _, err := store.PrepareOffboardingExport(ctx, cluster.OwnerDSN, id, name, request); err == nil {
		t.Fatal("prepared a final export while an import could still mutate the tenant")
	}
	runSQL(t, ctx, owner, `UPDATE river.river_job SET state='available' WHERE kind='run_import'`)
	runSQL(t, ctx, owner, `INSERT INTO exports(id,tenant_id,requested_by) VALUES(uuidv7(),$1,$2)`, key, user)
	record := prepare()
	if record.Status != "queued" || prepare().ID != record.ID {
		t.Fatalf("prepare/retry = %+v", record)
	}
	var cancelled bool
	if err := owner.QueryRow(ctx, `SELECT EXISTS(SELECT FROM exports WHERE tenant_id=$1 AND NOT final_offboarding AND status='failed')
		AND NOT EXISTS(SELECT FROM river.river_job WHERE kind='run_import')`, key).Scan(&cancelled); err != nil || !cancelled {
		t.Fatalf("queued tenant work was not stopped before final export: %t %v", cancelled, err)
	}
	pool, err := store.OpenPool(ctx, cluster.AppDSN, 0, 4)
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	if _, err := pool.Exec(ctx, "SELECT * FROM offboarding_receipts"); err == nil {
		t.Fatal("runtime role can read final export receipts")
	}
	queue, err := store.NewJobClient(pool, &river.Config{})
	if err != nil {
		t.Fatal(err)
	}
	repo := store.NewTenantData(pool, queue)
	var blobKey string
	build := func(record domain.ExportRecord) {
		t.Helper()
		job := domain.ExportJob{TenantID: id, ExportID: record.ID}
		if err := repo.StartExport(ctx, job); err != nil {
			t.Fatal(err)
		}
		if err := repo.BuildExport(ctx, job, func(data store.ExportSnapshot, key string) ([]byte, error) {
			blobKey = key
			var result strings.Builder
			if _, err := data.WriteTable(ctx, "sites", &result); err != nil {
				return nil, err
			}
			if !strings.Contains(result.String(), "Tenant archive site") || strings.Contains(result.String(), "Unrelated tenant site") {
				t.Fatalf("wrong archive scope: %s", result.String())
			}
			digest := sha256.Sum256([]byte("synthetic archive"))
			return digest[:], nil
		}); err != nil {
			t.Fatal(err)
		}
	}
	build(record)
	var count int
	if err := owner.QueryRow(ctx, `SELECT count(*) FROM river.river_job WHERE kind='send_email'`).Scan(&count); err != nil || count != 0 {
		t.Fatalf("final export emailed an unusable web link: %d %v", count, err)
	}
	if _, err := repo.Export(ctx, id, record.ID); !errors.Is(err, domain.ErrNotFound) {
		t.Fatalf("final archive available through normal HTTP repository: %v", err)
	}
	purger := &offboardPurger{}
	if err := store.FinalizeTenantOffboarding(ctx, cluster.OwnerDSN, id, name, purger); err == nil || purger.tenant != "" {
		t.Fatalf("purged before recording owner delivery: %q %v", purger.tenant, err)
	}
	opener := func(_ context.Context, archive string) (io.ReadCloser, error) {
		if archive != blobKey {
			t.Fatalf("opened unexpected archive %s", archive)
		}
		return io.NopCloser(strings.NewReader("synthetic archive")), nil
	}
	read := func(target domain.ExportRecord, open func(context.Context, string) (io.ReadCloser, error)) (string, error) {
		return store.DownloadOffboardingExport(ctx, cluster.OwnerDSN, id, name, request, target.ID, io.Discard, open)
	}
	receipt := store.OffboardingDisposition{Kind: "delivered", EvidenceRef: "receipt-78", ExportID: record.ID}
	if err := store.RecordOffboardingDisposition(ctx, cluster.OwnerDSN, id, name, request, receipt); err == nil {
		t.Fatal("recorded delivery of an archive that was never downloaded")
	}
	runSQL(t, ctx, owner, `UPDATE exports SET expires_at=now()-interval '1 hour' WHERE id=$1`, record.ID.String())
	if _, err := read(record, opener); err == nil {
		t.Fatal("downloaded expired final archive")
	}
	newRecord := prepare()
	if newRecord.ID == record.ID || newRecord.Status != "queued" {
		t.Fatalf("expired final export not refreshed: %+v", newRecord)
	}
	build(newRecord)
	failure := errors.New("transport interrupted")
	if _, err := read(newRecord, func(context.Context, string) (io.ReadCloser, error) { return nil, failure }); !errors.Is(err, failure) {
		t.Fatalf("first download failure = %v", err)
	}
	digest, err := read(newRecord, opener)
	want := sha256.Sum256([]byte("synthetic archive"))
	if err != nil || digest != hex.EncodeToString(want[:]) {
		t.Fatalf("downloaded digest = %q, %v", digest, err)
	}
	runSQL(t, ctx, owner, "UPDATE exports SET expires_at=now()-interval '1 second' WHERE id=$1", newRecord.ID.String())
	if err := repo.ExpireExports(ctx, id, func(context.Context, string) error { return nil }); err != nil {
		t.Fatal(err)
	}
	receipt.ExportID, receipt.SHA256 = newRecord.ID, digest
	if err := store.RecordOffboardingDisposition(ctx, cluster.OwnerDSN, id, name, "wrong-case", receipt); !errors.Is(err, domain.ErrConflict) {
		t.Fatalf("wrong signed request reference: %v", err)
	}
	wrongDigest := receipt
	wrongDigest.SHA256 = strings.Repeat("0", 64)
	if err := store.RecordOffboardingDisposition(ctx, cluster.OwnerDSN, id, name, request, wrongDigest); !errors.Is(err, domain.ErrConflict) {
		t.Fatalf("wrong archive digest: %v", err)
	}
	for range 2 {
		if err := store.RecordOffboardingDisposition(ctx, cluster.OwnerDSN, id, name, request, receipt); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := read(newRecord, opener); err == nil {
		t.Fatal("downloaded final archive after receipt revoked access")
	}
	if err := store.RecordOffboardingDisposition(ctx, cluster.OwnerDSN, id, name, request,
		store.OffboardingDisposition{Kind: "declined", EvidenceRef: "unrelated-decline"}); !errors.Is(err, domain.ErrConflict) {
		t.Fatalf("rewrote delivery receipt to a decline: %v", err)
	}
	// Both entry points require the verified export to belong to this handoff.
	runSQL(t, ctx, owner, "UPDATE exports SET final_offboarding=false WHERE id=$1", newRecord.ID.String())
	if err := store.RecordOffboardingDisposition(ctx, cluster.OwnerDSN, id, name, request, receipt); !errors.Is(err, domain.ErrConflict) {
		t.Fatalf("receipt replay accepted an export missing its supporting evidence: %v", err)
	}
	if err := store.FinalizeTenantOffboarding(ctx, cluster.OwnerDSN, id, name, purger); err == nil || purger.tenant != "" {
		t.Fatalf("missing final-export evidence reached physical deletion: %v", err)
	}
	if _, err := owner.Exec(ctx, "SELECT public.delete_tenant($1)", key); err == nil {
		t.Fatal("owner SQL removed the tenant after the handoff's evidence changed")
	}
	runSQL(t, ctx, owner, "UPDATE exports SET final_offboarding=true WHERE id=$1", newRecord.ID.String())
	if err := store.FinalizeTenantOffboarding(ctx, cluster.OwnerDSN, id, name, purger); err != nil {
		t.Fatal(err)
	}
	if err := owner.QueryRow(ctx, `SELECT count(*) FROM offboarding_receipts
		WHERE tenant_id=$1 AND disposition='delivered' AND evidence_ref='receipt-78' AND finalized_at IS NOT NULL`, key).Scan(&count); err != nil || count != 1 {
		t.Fatalf("receipt did not survive tenant purge: %d %v", count, err)
	}
	runSQL(t, ctx, owner, `UPDATE offboarding_receipts SET finalized_at=now()-interval '3 years' WHERE tenant_id=$1`, key)
	if err := store.NewRetention(pool).PurgeLogs(ctx); err != nil {
		t.Fatal(err)
	}
	if err := owner.QueryRow(ctx, `SELECT count(*) FROM offboarding_receipts WHERE tenant_id=$1`, key).Scan(&count); err != nil || count != 0 {
		t.Fatalf("expired receipt survived retention: %d %v", count, err)
	}
}
