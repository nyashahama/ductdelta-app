//go:build smoke

package store_test

import (
	"bytes"
	"crypto/sha256"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/nyashahama/ductdelta-app/internal/store"
	"github.com/nyashahama/ductdelta-app/internal/testkit"
)

// TestRestoreFileArguments verifies the actual operator command with local input files.
func TestRestoreFileArguments(t *testing.T) {
	ctx := t.Context()
	source := testkit.StartPostgres(t)
	if err := store.MigrateUp(ctx, source.OwnerDSN); err != nil {
		t.Fatal(err)
	}
	owner := connectOwner(t, ctx, source.OwnerDSN)
	snapshot := seedServiceFixture(t, ctx, owner, "restore-row-content-sentinel")
	manual := testkit.SyntheticManual()
	hash := sha256.Sum256(manual)
	runSQL(t, ctx, owner, "UPDATE uploads SET sha256=$1,bytes=$2 WHERE tenant_id=$3", hash[:], len(manual), snapshot.tenant)
	runSQL(t, ctx, owner, "UPDATE documents SET sha256=$1 WHERE id=$2", hash[:], snapshot.doc)
	runSQL(t, ctx, owner, `INSERT INTO river.river_job(kind,queue,args) VALUES ('send_email','urgent',
		'{"template":"sign_in_code","to":"existing-user@example.test","vars":{"SealedCode":"preexisting-sign-in-sentinel"}}')`)
	dir := t.TempDir()
	restoreTemp := filepath.Join(dir, "private volume+")
	if err := os.Mkdir(restoreTemp, 0700); err != nil {
		t.Fatal(err)
	}
	dump := filepath.Join(dir, "local backup.dump")
	counts := filepath.Join(dir, "local counts.tsv")
	object := filepath.Join(dir, "local backup.pdf")
	write := func(path string, contents []byte) {
		t.Helper()
		if err := os.WriteFile(path, contents, 0600); err != nil {
			t.Fatal(err)
		}
	}
	write(object, manual)
	restoreCommand(t, "pg_dump", "--format=custom", "--file", dump, "--dbname", source.OwnerDSN)
	manifest := restoreCountManifest(t, source)
	write(counts, manifest)
	script, err := filepath.Abs("../../scripts/restore-drill.sh")
	if err != nil {
		t.Fatal(err)
	}
	invoke := func(digest string) (string, error) {
		// #nosec G204 -- inputs are the synthetic files produced in this test.
		cmd := exec.CommandContext(ctx, script, filepath.Base(dump), filepath.Base(counts), filepath.Base(object), digest)
		cmd.Dir = dir
		cmd.Env = append(os.Environ(), "TMPDIR="+restoreTemp, "PGHOSTADDR=127.0.0.1", "PGPORT=1", "PGSERVICE=restore-drill-must-ignore",
			"DATABASE_OWNER_URL=postgres://127.0.0.1:1/never-use-this-database")
		out, err := cmd.CombinedOutput()
		return string(out), err
	}
	digest := fmt.Sprintf("%x", hash)
	out, err := invoke(digest)
	if err != nil || !strings.Contains(out, "sign_in=pass manual_read=pass session_open=pass") || !strings.Contains(out, "tables_matched=") || !strings.Contains(out, "object_sha256=pass") {
		t.Fatalf("supplied restore did not finish all service checks: %v\n%s", err, out)
	}
	if strings.Contains(out, "sentinel") || strings.Contains(out, "existing-user@example.test") {
		t.Fatal("supplied restore printed snapshot records")
	}
	for _, line := range strings.Split(out, "\n") {
		if _, summary, found := strings.Cut(line, "database_restore_and_smoke="); found {
			t.Log("database_restore_and_smoke=" + summary)
		}
	}
	out, err = invoke(strings.Repeat("0", 64))
	if err == nil || !strings.Contains(out, "object digest mismatch") || strings.Contains(out, "sign_in=pass") {
		t.Fatalf("invalid object digest did not fail before service checks: %v\n%s", err, out)
	}
	write(counts, append(manifest, []byte("public.snapshot_sentinel\t0\n")...))
	out, err = invoke(digest)
	if err == nil || !strings.Contains(out, "restored table counts differ") || strings.Contains(out, "sign_in=pass") || strings.Contains(out, "snapshot_sentinel") {
		t.Fatalf("mismatched count manifest reached service checks or appeared in output: %v\n%s", err, out)
	}
}

func TestSuppliedRestoreDrill(t *testing.T) {
	dump := os.Getenv("DUCTDELTA_RESTORE_DUMP")
	if dump == "" {
		t.Skip("run scripts/restore-drill.sh with the backup files")
	}
	start := time.Now()
	verifyRestoreObject(t, os.Getenv("DUCTDELTA_RESTORE_OBJECT"), os.Getenv("DUCTDELTA_RESTORE_SHA256"))
	// #nosec G304 -- the operator supplies the local count manifest explicitly.
	expected, err := os.ReadFile(os.Getenv("DUCTDELTA_RESTORE_COUNTS"))
	if err != nil {
		t.Fatal("read restore count manifest")
	}
	ctx := t.Context()
	dest := testkit.StartRestorePostgres(t)
	databaseStart := time.Now()
	restoreArchive(t, dest, dump)
	actual := restoreCountManifest(t, dest)
	if !bytes.Equal(actual, expected) {
		t.Fatal("restored table counts differ from the snapshot manifest")
	}
	if err := store.MigrateUp(ctx, dest.OwnerDSN); err != nil {
		t.Fatal("migrate the restored database to head")
	}
	restored := connectOwner(t, ctx, dest.OwnerDSN)
	fixture := seedServiceFixture(t, ctx, restored, "Synthetic restore service fixture")
	smokeRestoredServices(t, dest.AppDSN, restored, fixture)
	t.Logf("database_restore_and_smoke=%s object_and_database_exercise=%s tables_matched=%d sign_in=pass manual_read=pass session_open=pass object_sha256=pass",
		time.Since(databaseStart).Round(time.Millisecond), time.Since(start).Round(time.Millisecond), bytes.Count(actual, []byte{'\n'}))
}

func verifyRestoreObject(t *testing.T, name, want string) {
	t.Helper()
	// #nosec G304 -- the operator supplies the local recovered object explicitly.
	file, err := os.Open(name)
	if err != nil {
		t.Fatal("open recovered object")
	}
	hash := sha256.New()
	_, err = io.Copy(hash, file)
	if err := errors.Join(err, file.Close()); err != nil {
		t.Fatal("read recovered object for digest verification")
	}
	if fmt.Sprintf("%x", hash.Sum(nil)) != want {
		t.Fatal("object digest mismatch")
	}
}
