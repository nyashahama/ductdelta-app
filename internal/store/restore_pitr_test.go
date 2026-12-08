//go:build smoke

package store_test

import (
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

func TestPointInTimeRestoreDrill(t *testing.T) {
	// The drill must always use its own sockets, even on an operator's machine.
	t.Setenv("PGHOSTADDR", "127.0.0.1")
	t.Setenv("PGPORT", "1")
	t.Setenv("PGSERVICE", "unused-disposable-profile")
	backup := testkit.NewWALBackup(t)
	var target time.Time
	var f serviceFixture
	var tech auth.Principal
	var first, second domain.JobUpdate
	update := func(job domain.JobID, version int, fault string) domain.JobUpdate {
		return domain.JobUpdate{JobAction: domain.JobAction{ID: job, Version: version, Key: domain.IdempotencyKey(uuid.Must(uuid.NewV7()))}, ReportedFault: &fault}
	}
	field := func(t *testing.T, cluster *testkit.Postgres) *app.Field {
		t.Helper()
		pool, err := store.OpenPool(t.Context(), cluster.AppDSN, 0, 3)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(pool.Close)
		return app.NewField(store.NewField(pool))
	}
	receipts := func(t *testing.T, db *pgx.Conn, wantLater bool) {
		t.Helper()
		var earlier, later bool
		err := db.QueryRow(t.Context(), `SELECT
EXISTS(SELECT 1 FROM idempotency_keys WHERE tenant_id=$1 AND key=$2),
EXISTS(SELECT 1 FROM idempotency_keys WHERE tenant_id=$1 AND key=$3)`, f.tenant, first.Key.String(), second.Key.String()).Scan(&earlier, &later)
		if err != nil || !earlier || later != wantLater {
			t.Fatalf("commit receipts at recovery boundary: first=%t later=%t want_later=%t err=%v", earlier, later, wantLater, err)
		}
	}

	// The primary and its data directory are gone before recovery begins.
	if !t.Run("primary", func(t *testing.T) {
		ctx := t.Context()
		primary := backup.StartPrimary(t)
		if err := store.MigrateUp(ctx, primary.OwnerDSN); err != nil {
			t.Fatal(err)
		}
		db := connectOwner(t, ctx, primary.OwnerDSN)
		f = seedServiceFixture(t, ctx, db, "Point-in-time recovery")
		tech = auth.Principal{TenantID: domain.TenantID(uuid.MustParse(f.tenant)), UserID: domain.UserID(uuid.MustParse(f.user)), Role: auth.Tech}
		jobs := field(t, primary)
		job := domain.JobID(uuid.MustParse(f.job))
		original, err := jobs.Job(ctx, tech, job)
		if err != nil {
			t.Fatal(err)
		}
		backup.TakeBase(t, primary)
		first = update(job, original.Version, "Technician edit before recovery target")
		accepted, err := jobs.UpdateJob(ctx, tech, first)
		if err != nil || accepted.Version != original.Version+1 {
			t.Fatalf("commit first edit: version=%d err=%v", accepted.Version, err)
		}
		if err := db.QueryRow(ctx, "SELECT clock_timestamp()").Scan(&target); err != nil {
			t.Fatal(err)
		}
		second = update(job, accepted.Version, "Later edit beyond recovery target")
		changed, err := jobs.UpdateJob(ctx, tech, second)
		if err != nil || changed.Version != accepted.Version+1 || changed.ReportedFault == nil || *changed.ReportedFault != *second.ReportedFault {
			t.Fatalf("commit later edit: version=%d err=%v", changed.Version, err)
		}
		receipts(t, db, true)
		backup.ArchiveCommits(t, primary)
	}) {
		t.FailNow()
	}
	if target.IsZero() {
		t.Skip("the primary requires PostgreSQL 18 and pgvector")
	}

	started := time.Now()
	dest := backup.RestoreAt(t, target)
	ctx := t.Context()
	jobs := field(t, dest)
	got, err := jobs.Job(ctx, tech, first.ID)
	if err != nil || got.Version != first.Version+1 || got.ReportedFault == nil || *got.ReportedFault != *first.ReportedFault {
		t.Fatalf("restore must include the edit accepted after backup and before the target: version=%d want=%d err=%v", got.Version, first.Version+1, err)
	}
	db := connectOwner(t, ctx, dest.OwnerDSN)
	receipts(t, db, false)
	replayed, err := jobs.UpdateJob(ctx, tech, first)
	if err != nil || replayed.Version != got.Version {
		t.Fatalf("retry acknowledged edit after recovery: version=%d err=%v", replayed.Version, err)
	}
	smokeRestoredServices(t, dest.AppDSN, db, f)
	t.Logf("target=%s recovery_and_service_checks=%s first_edit=retained later_edit=excluded retry=deduplicated sign_in=pass manual_read=pass session_open=pass", target.UTC().Format(time.RFC3339Nano), time.Since(started).Round(time.Millisecond))
}
