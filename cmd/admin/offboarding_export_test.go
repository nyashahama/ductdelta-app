package main

import (
	"bytes"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/jackc/pgx/v5"
	"github.com/nyashahama/ductdelta-app/internal/testkit"
)

func TestAdminOffboardingExportDownloadAndReceipt(t *testing.T) {
	ctx := t.Context()
	pg := testkit.StartPostgres(t)
	var correct atomic.Bool
	storage := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet || !strings.HasPrefix(r.URL.Path, "/synthetic/t/") ||
			!strings.Contains(r.URL.Path, "/exports/") {
			http.Error(w, "unexpected request", http.StatusBadRequest)
			return
		}
		if !correct.Load() {
			_, _ = io.WriteString(w, "different archive")
			return
		}
		_, _ = io.WriteString(w, "synthetic archive")
	}))
	defer storage.Close()
	env := map[string]string{
		"DATABASE_OWNER_URL": pg.OwnerDSN, "BLOB_ENDPOINT": storage.URL, "BLOB_REGION": "us-east-1",
		"BLOB_BUCKET": "synthetic", "BLOB_ACCESS_KEY": "fixture", "BLOB_SECRET_KEY": "fixture",
	}
	run := func(want int, args ...string) string {
		t.Helper()
		var out, diag bytes.Buffer
		code := execute(ctx, args, func(s string) string { return env[s] }, &out, &diag)
		if code != want {
			t.Fatalf("%v returned %d instead of %d: %s", args, code, want, diag.String())
		}
		return strings.TrimSpace(out.String())
	}
	run(0, "migrate", "up")
	tenant := run(0, "provision-tenant", "--name=Synthetic tenant", "--admin-name=Tech Admin", "--admin-email=tech@example.test")
	run(0, "mark-offboarding", "--tenant-id="+tenant, "--confirm=Synthetic tenant", "--request-ref=case-202")
	base := []string{"--tenant-id=" + tenant, "--confirm=Synthetic tenant", "--request-ref=case-202"}
	sub := func(want int, name string, flags ...string) string {
		t.Helper()
		args := append([]string{"offboarding-export", name}, base...)
		return run(want, append(args, flags...)...)
	}
	var id, state string
	if _, err := fmt.Sscan(sub(0, "prepare"), &id, &state); err != nil || state != "queued" {
		t.Fatalf("prepare = %s, %s, %v", id, state, err)
	}
	db, err := pgx.Connect(ctx, pg.OwnerDSN)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = db.Close(ctx) }()
	if _, err := db.Exec(ctx, "UPDATE exports SET status='running' WHERE id=$1", id); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(ctx, `UPDATE exports SET status='ready',archive_key=$2,archive_sha256=sha256('synthetic archive'::bytea),expires_at=now()+interval '7 days' WHERE id=$1`, id,
		"t/"+tenant+"/exports/"+id+".tar.gz"); err != nil {
		t.Fatal(err)
	}
	file := filepath.Join(t.TempDir(), "archive.tar.gz")
	flags := []string{"--export-id=" + id, "--output=" + file}
	sub(1, "download", flags...)
	if _, err := os.Stat(file); !os.IsNotExist(err) {
		t.Fatal("changed final archive was published at the requested path")
	}
	correct.Store(true)
	digest := sub(0, "download", flags...)
	if len(digest) != 64 {
		t.Fatalf("download digest = %q", digest)
	}
	sub(1, "download", flags...)
	info, err := os.Stat(file)
	if err != nil {
		t.Fatal(err)
	}
	content, err := os.ReadFile(file)
	if err != nil || string(content) != "synthetic archive" || info.Mode().Perm() != 0600 {
		t.Fatalf("private file content/mode = %q %s %v", content, info.Mode(), err)
	}
	sub(0, "record", "--disposition=delivered", "--evidence-ref=delivery-420", "--export-id="+id, "--sha256="+digest)
	sub(1, "download", "--export-id="+id, "--output="+filepath.Join(t.TempDir(), "revoked.tar.gz"))
}
