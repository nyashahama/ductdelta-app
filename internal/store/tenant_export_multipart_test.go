//go:build smoke

package store_test

import (
	"bytes"
	"crypto/rand"
	"crypto/sha256"
	"errors"
	"fmt"
	"net/url"
	"os"
	"testing"

	"github.com/nyashahama/ductdelta-app/internal/app"
	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/providers/blob"
	"github.com/nyashahama/ductdelta-app/internal/store"
	"github.com/nyashahama/ductdelta-app/internal/testkit"
	"github.com/riverqueue/river"
)

// The drill starts its own empty local bucket and checks its multipart state
// after this test. A changed last byte forces the failure after a full part.
func TestMultipartFinalExport(t *testing.T) {
	endpoint := os.Getenv("DUCTDELTA_EXPORT_DRILL_URL")
	if endpoint == "" {
		t.Skip("run just export-drill to start the disposable object store")
	}
	u, err := url.Parse(endpoint)
	if err != nil || u.Scheme != "http" || u.Hostname() != "127.0.0.1" {
		t.Fatal("the export drill requires its loopback object store")
	}
	objects, err := blob.NewS3(blob.S3Config{Endpoint: endpoint, Bucket: "export-drill",
		Region: "us-east-1", AccessKey: "synthetic", SecretKey: "synthetic"})
	if err != nil {
		t.Fatal(err)
	}
	ctx := t.Context()
	pg := testkit.StartPostgres(t)
	if err := store.MigrateUp(ctx, pg.OwnerDSN); err != nil {
		t.Fatal(err)
	}
	owner := connectOwner(t, ctx, pg.OwnerDSN)
	const name, request = "Synthetic export drill", "multipart-transfer"
	f := seedServiceFixture(t, ctx, owner, name)
	tenant, _ := domain.ParseTenantID(f.tenant)
	runSQL(t, ctx, owner, "UPDATE users SET role='admin' WHERE id=$1", f.user)
	var key string
	if err := owner.QueryRow(ctx, "SELECT blob_key FROM documents WHERE id=$1", f.doc).Scan(&key); err != nil {
		t.Fatal(err)
	}
	// Incompressible page images make the archive exceed one eight MiB part.
	manual := scaleManualPDFWithPixels(280, nil, func(_ int, pixels []byte) { rand.Read(pixels) })
	original := sha256.Sum256(manual)
	runSQL(t, ctx, owner, "UPDATE uploads SET sha256=$1,bytes=$2 WHERE key=$3", original[:], len(manual), key)
	runSQL(t, ctx, owner, "UPDATE documents SET sha256=$1 WHERE id=$2", original[:], f.doc)
	if err := store.MarkOffboarding(ctx, pg.OwnerDSN, tenant, name, request); err != nil {
		t.Fatal(err)
	}
	row, err := store.PrepareOffboardingExport(ctx, pg.OwnerDSN, tenant, name, request)
	if err != nil {
		t.Fatal(err)
	}
	pool, err := store.OpenPool(ctx, pg.AppDSN, 0, 3)
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	queue, err := store.NewJobClient(pool, &river.Config{})
	if err != nil {
		t.Fatal(err)
	}
	worker := app.NewTenantDataWorker(store.NewTenantData(pool, queue), objects)
	job := domain.ExportJob{TenantID: tenant, ExportID: row.ID}
	archiveKey := "t/" + f.tenant + "/exports/" + row.ID.String() + ".tar.gz"
	manual[len(manual)-1] ^= 1
	if err := objects.Put(ctx, key, "application/pdf", manual); err != nil {
		t.Fatal(err)
	}
	if err := worker.RunExport(ctx, job, false); err == nil {
		t.Fatal("accepted a changed original")
	}
	if _, err := objects.Head(ctx, archiveKey); !errors.Is(err, blob.ErrNotFound) {
		t.Fatalf("partial multipart export was published: %v", err)
	}
	manual[len(manual)-1] ^= 1
	if err := objects.Put(ctx, key, "application/pdf", manual); err != nil {
		t.Fatal(err)
	}
	if err := worker.RunExport(ctx, job, false); err != nil {
		t.Fatal(err)
	}
	var downloaded bytes.Buffer
	sum, err := store.DownloadOffboardingExport(ctx, pg.OwnerDSN, tenant, name, request, row.ID, &downloaded, objects.Get)
	if err != nil {
		t.Fatal(err)
	}
	if sum != fmt.Sprintf("%x", sha256.Sum256(downloaded.Bytes())) || downloaded.Len() <= 8<<20 {
		t.Fatalf("multipart download has an incorrect checksum or length: %d bytes", downloaded.Len())
	}
	recovered := tenantArchive(t, downloaded.Bytes(), row.ID.String())["files/manuals/"+f.doc+".pdf"]
	if !bytes.Equal(recovered, manual) {
		t.Fatal("exported manual differs from the original")
	}
	t.Logf("verified archive_bytes=%d original_bytes=%d", downloaded.Len(), len(recovered))
}
