//go:build smoke

package store_test

import (
	"bytes"
	"crypto/sha256"
	"fmt"
	"maps"
	"net/netip"
	"os"
	"os/exec"
	"path/filepath"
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

func TestLogicalRestoreDrill(t *testing.T) {
	ctx := t.Context()
	source := testkit.StartPostgres(t)
	if err := store.MigrateUp(ctx, source.OwnerDSN); err != nil {
		t.Fatal(err)
	}
	db := connectOwner(t, ctx, source.OwnerDSN)
	f := seedServiceFixture(t, ctx, db, "Recovery fixture")
	count := func(conn *pgx.Conn) map[string]int64 {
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
	expected := count(db)
	dir := t.TempDir()
	runPG := func(name string, args ...string) {
		t.Helper()
		program := name
		if bin := os.Getenv("PG_BINDIR"); bin != "" {
			program = filepath.Join(bin, name)
		}
		// #nosec G204 -- the smoke fixture invokes the same PG18 client tools as the release drill.
		if out, err := exec.CommandContext(ctx, program, args...).CombinedOutput(); err != nil {
			t.Fatalf("%s: %s (%v)", name, out, err)
		}
	}
	snapshot := time.Now()
	dump := filepath.Join(dir, "fixture.dump")
	runPG("pg_dump", "--format=custom", "--file", dump, "--dbname", source.OwnerDSN)
	dest := testkit.StartPostgres(t)
	start := time.Now()
	runPG("pg_restore", "--exit-on-error", "--single-transaction", "--dbname", dest.BootstrapDSN, dump)
	if err := store.MigrateUp(ctx, dest.OwnerDSN); err != nil {
		t.Fatal(err)
	}
	restored := connectOwner(t, ctx, dest.OwnerDSN)
	if actual := count(restored); !maps.Equal(actual, expected) {
		t.Fatal("restored table counts differ", actual, expected)
	}
	pool, err := store.OpenPool(ctx, dest.AppDSN, 0, 4)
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
	if err := restored.QueryRow(ctx, "SELECT args->'vars'->>'SealedCode' FROM river.river_job WHERE args->>'template'='sign_in_code'").Scan(&encrypted); err != nil {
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
	if p.TenantID.String() != f.tenant {
		t.Fatal("restored sign-in selected another tenant")
	}
	page, err := store.NewLibraryStore(pool, nil).ManualPage(ctx, f.tenant, f.page)
	if err != nil || page.Text != "Synthetic diagram" {
		t.Fatal(page.Text, err)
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
	localObject := []byte("%PDF-1.7\nSynthetic recovery object\n%%EOF\n")
	digest := sha256.Sum256(localObject)
	archive := filepath.Join(dir, fmt.Sprintf("%x", digest))
	if err := os.WriteFile(archive, localObject, 0600); err != nil {
		t.Fatal(err)
	}
	// Restore an immutable object copy from a local stand-in for the offsite bucket.
	data, err := os.ReadFile(archive)
	if err != nil || sha256.Sum256(data) != digest {
		t.Fatal("object integrity mismatch", err)
	}
	t.Logf("dump_age=%s restore_and_smoke=%s tables_matched=%d sign_in=pass manual_read=pass session_open=pass local_object_sha256=%x", start.Sub(snapshot).Round(time.Millisecond), time.Since(start).Round(time.Millisecond), len(expected), digest)
}
