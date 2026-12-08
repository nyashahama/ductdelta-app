//go:build scale

package store_test

import (
	"fmt"
	"testing"
	"time"

	"github.com/nyashahama/ductdelta-app/internal/store"
	"github.com/nyashahama/ductdelta-app/internal/store/loadseed"
	"github.com/nyashahama/ductdelta-app/internal/testkit"
)

// Exercise the design-point job history on its own. Manual page vectors do not
// participate in either migration. Half the tenants have active coverage.
func TestCallbackEvidenceUpgradeAtDesignPoint(t *testing.T) {
	ctx := t.Context()
	pg := testkit.StartPostgres(t)
	// Start with the real River schema, release grants and both migration histories.
	if err := store.MigrateUp(ctx, pg.OwnerDSN); err != nil {
		t.Fatal(err)
	}
	migrations := callbackMigrationProvider(t, pg.OwnerDSN)
	if _, err := migrations.DownTo(ctx, 82); err != nil {
		t.Fatal(err)
	}
	owner := connectOwner(t, ctx, pg.OwnerDSN)
	runSQL(t, ctx, owner, "UPDATE schema_compatibility SET release_head=82")
	profile, err := loadseed.ProfileFor("full")
	if err != nil {
		t.Fatal(err)
	}
	for i := range profile.Tenants {
		f := seedServiceFixture(t, ctx, owner, fmt.Sprintf("Scale tenant %d", i))
		if i%2 == 0 {
			runSQL(t, ctx, owner, "UPDATE jobs SET status='cancelled',closed_at=now() WHERE id=$1", f.job)
		}
		runSQL(t, ctx, owner, `WITH input AS MATERIALIZED (
			SELECT n,uuidv7() AS job FROM generate_series(1,$4::int) g(n)
		), historical AS (
			INSERT INTO jobs(id,tenant_id,asset_id,created_by,assigned_to,status,opened_at,closed_at)
			SELECT job,$1,$2,$3,$3,'closed',now()-interval '101 days',now()-interval '100 days' FROM input RETURNING id
		)
		INSERT INTO fix_records(id,tenant_id,job_id,asset_id,symptom,root_cause,action,confirmed_by,confirmed_at,editable_until,outcome,outcome_source)
		SELECT uuidv7(),$1,h.id,$2,'Synthetic','Synthetic','Synthetic',$3,now()-interval '100 days',now()-interval '99 days',
			CASE WHEN i.n%4<2 THEN 'held' ELSE 'unknown' END, CASE WHEN i.n%4=0 THEN 'lead' ELSE 'labeller' END
		FROM input i JOIN historical h ON h.id=i.job`, f.tenant, f.asset, f.user, profile.JobsPerTenant)
	}
	runSQL(t, ctx, owner, "ANALYZE jobs,fix_records,callbacks,imports")
	start := time.Now()
	if err := store.MigrateUp(ctx, pg.OwnerDSN); err != nil {
		t.Fatal(err)
	}
	elapsed := time.Since(start)
	var histories, markedUnknown, markedHeld, markedLead int
	if err := owner.QueryRow(ctx, `SELECT count(*),
		count(*) FILTER (WHERE outcome='unknown' AND outcome_recheck_at IS NOT NULL),
		count(*) FILTER (WHERE outcome='held' AND outcome_recheck_at IS NOT NULL),
		count(*) FILTER (WHERE outcome_source='lead' AND outcome_recheck_at IS NOT NULL)
		FROM fix_records`).Scan(&histories, &markedUnknown, &markedHeld, &markedLead); err != nil {
		t.Fatal(err)
	}
	if histories != 10_000 || markedUnknown != 2_500 || markedHeld != 1_250 || markedLead != 0 {
		t.Fatalf("histories=%d marked unknown=%d held=%d lead=%d", histories, markedUnknown, markedHeld, markedLead)
	}
	pool, err := store.OpenPool(ctx, pg.AppDSN, 0, 2)
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	start = time.Now()
	batch, err := store.NewOutcomeLabels(pool).Due(ctx, time.Now())
	if err != nil || len(batch) != 200 {
		t.Fatalf("runtime dispatch=%d, error=%v", len(batch), err)
	}
	t.Logf("tenants=%d histories=%d marked_unknown=%d marked_held=%d marked_lead=%d migration=%s runtime_first_batch=%d dispatch=%s",
		profile.Tenants, histories, markedUnknown, markedHeld, markedLead, elapsed.Round(time.Millisecond), len(batch), time.Since(start).Round(time.Millisecond))
}
