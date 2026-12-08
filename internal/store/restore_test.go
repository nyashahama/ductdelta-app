//go:build smoke

package store_test

import (
	"bytes"
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"io"
	"maps"
	"net/netip"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/nyashahama/ductdelta-app/internal/app"
	"github.com/nyashahama/ductdelta-app/internal/auth"
	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/store"
	"github.com/nyashahama/ductdelta-app/internal/testkit"
)

// recoverDrillObject destroys the synthetic primary copy and returns the bytes
// recovered from its separately named, write-once backup.
func recoverDrillObject(t *testing.T, object []byte, digest [32]byte) ([]byte, string) {
	t.Helper()
	if os.Getenv("DUCTDELTA_RESTORE_MOTO") == "1" {
		cmd := exec.CommandContext(t.Context(), "uv", "run", "--offline", "--no-project", "--with", "moto[server]==5.2.7", "python", "../../scripts/restore-object.py")
		cmd.Stdin = bytes.NewReader(object)
		var logs bytes.Buffer
		cmd.Stderr = &logs
		recovered, err := cmd.Output()
		if err != nil {
			t.Fatalf("S3 restore: %v: %s", err, logs.String())
		}
		return recovered, "local-s3"
	}
	primary := filepath.Join(t.TempDir(), "manual.pdf")
	if err := os.WriteFile(primary, object, 0600); err != nil {
		t.Fatal(err)
	}
	source, err := os.Open(primary)
	if err != nil {
		t.Fatal(err)
	}
	backup := filepath.Join(t.TempDir(), fmt.Sprintf("%x", digest))
	archived, err := os.OpenFile(backup, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0400)
	if err != nil {
		t.Fatal(err)
	}
	_, copyErr := io.Copy(archived, source)
	if err := errors.Join(copyErr, archived.Close(), source.Close()); err != nil {
		t.Fatal(err)
	}
	if err := os.Remove(primary); err != nil {
		t.Fatal(err)
	}
	data, err := os.ReadFile(backup)
	if err != nil {
		t.Fatal(err)
	}
	return data, "local-file"
}

func TestLogicalRestoreDrill(t *testing.T) {
	ctx := t.Context()
	source := testkit.StartPostgres(t)
	if err := store.MigrateUp(ctx, source.OwnerDSN); err != nil {
		t.Fatal(err)
	}
	db := connectOwner(t, ctx, source.OwnerDSN)
	f := seedServiceFixture(t, ctx, db, "Recovery fixture")
	object := testkit.SyntheticManual()
	digest := sha256.Sum256(object)
	runSQL(t, ctx, db, "UPDATE uploads SET sha256=$1,bytes=$2 WHERE tenant_id=$3", digest[:], len(object), f.tenant)
	runSQL(t, ctx, db, "UPDATE documents SET sha256=$1 WHERE id=$2", digest[:], f.doc)
	count := func(conn interface {
		Query(context.Context, string, ...any) (pgx.Rows, error)
		QueryRow(context.Context, string, ...any) pgx.Row
	}) map[string]int64 {
		t.Helper()
		rows, err := conn.Query(ctx, `SELECT schemaname,tablename FROM pg_tables WHERE schemaname IN ('public','river') ORDER BY 1,2`)
		if err != nil {
			t.Fatal(err)
		}
		tables, err := pgx.CollectRows(rows, func(r pgx.CollectableRow) (pgx.Identifier, error) {
			var schema, table string
			err := r.Scan(&schema, &table)
			return pgx.Identifier{schema, table}, err
		})
		if err != nil {
			t.Fatal(err)
		}
		counts := map[string]int64{}
		for _, id := range tables {
			var n int64
			// #nosec G202 -- pgx quotes catalog-provided identifiers.
			if err := conn.QueryRow(ctx, "SELECT count(*) FROM "+id.Sanitize()).Scan(&n); err != nil {
				t.Fatal(err)
			}
			counts[id.Sanitize()] = n
		}
		return counts
	}
	snapshot := time.Now()
	tx, err := db.BeginTx(ctx, pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly})
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = tx.Rollback(context.Background()) }()
	var snapshotID string
	if err := tx.QueryRow(ctx, "SELECT pg_export_snapshot()").Scan(&snapshotID); err != nil {
		t.Fatal(err)
	}
	expected := count(tx)
	// A concurrent committed write after the count snapshot must be absent from the dump.
	other := connectOwner(t, ctx, source.OwnerDSN)
	runSQL(t, ctx, other, "INSERT INTO tenants(name) VALUES('Synthetic post-snapshot tenant')")
	dir := t.TempDir()
	dump := filepath.Join(dir, "fixture.dump")
	restoreCommand(t, "pg_dump", "--format=custom", "--snapshot", snapshotID, "--file", dump, "--dbname", source.OwnerDSN)
	if err := tx.Commit(ctx); err != nil {
		t.Fatal(err)
	}
	recoveryStart := time.Now()
	recovered, objectMode := recoverDrillObject(t, object, digest)
	dest := testkit.StartPostgres(t)
	start := time.Now()
	restoreArchive(t, dest, dump)
	if err := store.MigrateUp(ctx, dest.OwnerDSN); err != nil {
		t.Fatal(err)
	}
	restored := connectOwner(t, ctx, dest.OwnerDSN)
	if actual := count(restored); !maps.Equal(actual, expected) {
		t.Fatal("restored table counts differ", actual, expected)
	}
	smokeRestoredServices(t, dest.AppDSN, restored, f)
	var expectedHash []byte
	if err := restored.QueryRow(ctx, "SELECT u.sha256 FROM documents d JOIN uploads u ON u.tenant_id=d.tenant_id AND u.key=d.blob_key AND u.sha256=d.sha256 WHERE d.id=$1", f.doc).Scan(&expectedHash); err != nil {
		t.Fatal(err)
	}
	gotHash := sha256.Sum256(recovered)
	if !bytes.Equal(gotHash[:], expectedHash) {
		t.Fatal("recovered manual differs from its restored database record")
	}
	t.Logf("dump_age=%s database_restore_and_smoke=%s object_and_database_exercise=%s tables_matched=%d sign_in=pass manual_read=pass session_open=pass object_store=%s recovered_sha256=%x", start.Sub(snapshot).Round(time.Millisecond), time.Since(start).Round(time.Millisecond), time.Since(recoveryStart).Round(time.Millisecond), len(expected), objectMode, gotHash)
}

func smokeRestoredServices(t *testing.T, appDSN string, restored *pgx.Conn, f serviceFixture) {
	t.Helper()
	ctx := t.Context()
	pool, err := store.OpenPool(ctx, appDSN, 0, 4)
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	if err := store.Ready(ctx, pool); err != nil {
		t.Fatal(err)
	}
	secret := bytes.Repeat([]byte("r"), 32)
	credentials, err := auth.NewCredentials(secret)
	if err != nil {
		t.Fatal(err)
	}
	queue, err := store.NewEmailQueue(pool)
	if err != nil {
		t.Fatal(err)
	}
	identity := app.NewIdentity(store.NewIdentity(pool, queue), credentials)
	email := f.user + "@example.test"
	meta := auth.RequestMeta{IP: netip.MustParseAddr("127.0.0.1"), RequestID: "restore-drill"}
	if err := identity.RequestCode(ctx, email, meta); err != nil {
		t.Fatal(err)
	}
	var encrypted string
	if err := restored.QueryRow(ctx, "SELECT args->'vars'->>'SealedCode' FROM river.river_job WHERE kind='send_email' AND args->>'template'='sign_in_code' AND args->>'to'=$1", email).Scan(&encrypted); err != nil {
		t.Fatal(err)
	}
	code, err := auth.OpenCode(secret, encrypted)
	if err != nil {
		t.Fatal(err)
	}
	session, err := identity.VerifyCode(ctx, email, code, "mobile", meta)
	if err != nil {
		t.Fatal(err)
	}
	p := session.Principal
	if p.TenantID.String() != f.tenant || p.UserID.String() != f.user {
		t.Fatal("restored sign-in selected another tenant")
	}
	page, err := store.NewLibraryStore(pool, nil).ManualPage(ctx, f.tenant, f.page)
	if err != nil || page.Text != "Synthetic diagram" {
		t.Fatal("read synthetic manual after restore", err)
	}
	asset, _ := domain.ParseAssetID(f.asset)
	jobID := domain.JobID(uuid.Must(uuid.NewV7()))
	if _, _, err := app.NewField(store.NewField(pool)).CreateJob(ctx, p, domain.JobInput{ID: jobID, AssetID: &asset}, "restore-drill"); err != nil {
		t.Fatal(err)
	}
	input := app.DiagnosisStart{ID: domain.SessionID(uuid.Must(uuid.NewV7())), JobID: jobID, SymptomEventID: domain.EventID(uuid.Must(uuid.NewV7())), Source: "typed", Symptom: "Restored synthetic unit"}
	opened, err := store.NewSessions(pool).Start(ctx, p, input)
	if err != nil || !opened.Created {
		t.Fatal("open diagnosis after restore", err)
	}
}

// restoreCommand invokes the PG18 client tools for a harness-created socket.
// Keep PostgreSQL error detail out of output because it can include row values.
func restoreCommand(t *testing.T, name string, args ...string) []byte {
	t.Helper()
	bin := os.Getenv("PG_BINDIR")
	if bin == "" {
		result, err := exec.CommandContext(t.Context(), "pg_config", "--bindir").Output()
		if err != nil {
			t.Fatal("locate PostgreSQL client tools", err)
		}
		bin = strings.TrimSpace(string(result))
	}
	// #nosec G204 -- the restore uses fixed tools, local paths and harness-generated DSNs.
	out, err := exec.CommandContext(t.Context(), filepath.Join(bin, name), args...).Output()
	if err != nil {
		t.Fatalf("%s on the disposable cluster failed: %v", name, err)
	}
	return out
}

func restoreArchive(t *testing.T, dest *testkit.Postgres, dump string) {
	t.Helper()
	restoreCommand(t, "pg_restore", "--exit-on-error", "--single-transaction", "--dbname", dest.BootstrapDSN, "--", dump)
}

func restoreCountManifest(t *testing.T, db *testkit.Postgres) []byte {
	t.Helper()
	return restoreCommand(t, "psql", "-X", "-qAt", "-v", "ON_ERROR_STOP=1", "-F", "\t",
		"--dbname", db.BootstrapDSN, "-f", "../../scripts/backup-counts.sql")
}
