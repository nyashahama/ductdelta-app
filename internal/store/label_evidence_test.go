package store_test

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/nyashahama/ductdelta-app/internal/app"
	"github.com/nyashahama/ductdelta-app/internal/brain"
	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/llm"
	"github.com/nyashahama/ductdelta-app/internal/store"
	"github.com/nyashahama/ductdelta-app/internal/testkit"
)

func TestLateCallbackEvidenceAndImportedCoverage(t *testing.T) {
	ctx := t.Context()
	pg := testkit.StartPostgres(t)
	if err := store.MigrateUp(ctx, pg.OwnerDSN); err != nil {
		t.Fatal(err)
	}
	owner := connectOwner(t, ctx, pg.OwnerDSN)
	pool, err := store.OpenPool(ctx, pg.AppDSN, 0, 4)
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	repo := store.NewOutcomeLabels(pool)
	model := &evidenceClassifier{}
	labeller := app.NewOutcomeLabeller(repo, brain.NewCallbackClassifier(model))
	local, err := time.LoadLocation("Australia/Sydney")
	if err != nil {
		t.Fatal(err)
	}
	// The 90-calendar-day window crosses a daylight saving time change.
	day90 := time.Date(2026, 12, 8, 0, 5, 0, 0, local)
	confirmed := day90.AddDate(0, 0, -90).Add(13 * time.Hour)
	type fixture struct {
		serviceFixture
		tenantID domain.TenantID
		fixID    domain.FixRecordID
	}
	seedAt := func(label, zone string, confirmed time.Time) fixture {
		t.Helper()
		data := seedServiceFixture(t, ctx, owner, label)
		id := uuidText(t, ctx, owner)
		runSQL(t, ctx, owner, `UPDATE tenants SET time_zone=$2 WHERE id=$1`, data.tenant, zone)
		runSQL(t, ctx, owner, `UPDATE jobs SET opened_at=$2 WHERE id=$1`, data.job, confirmed.Add(-time.Hour))
		runSQL(t, ctx, owner, `INSERT INTO fix_records(id,tenant_id,job_id,asset_id,symptom,root_cause,action,confirmed_by,confirmed_at,editable_until)
		 VALUES($1,$2,$3,$4,'Synthetic','Synthetic','Synthetic',$5,$6,$6)`, id, data.tenant, data.job, data.asset, data.user, confirmed)
		tenant, _ := domain.ParseTenantID(data.tenant)
		fix, _ := domain.ParseFixRecordID(id)
		return fixture{data, tenant, fix}
	}
	seed := func(label string) fixture {
		t.Helper()
		return seedAt(label, local.String(), confirmed)
	}
	runAsTenant := func(f fixture, sql string, args ...any) {
		t.Helper()
		if err := store.WithTenantTx(ctx, pool, f.tenant, func(tx pgx.Tx) error {
			_, err := tx.Exec(ctx, sql, args...)
			return err
		}); err != nil {
			t.Fatal(err)
		}
	}
	job := func(f fixture, opened time.Time, fault string) string {
		t.Helper()
		id := uuidText(t, ctx, owner)
		runAsTenant(f, `INSERT INTO jobs(id,tenant_id,asset_id,created_by,opened_at,reported_fault,source) VALUES($1,$2,$3,$4,$5,$6,'import')`, id, f.tenant, f.asset, f.user, opened, fault)
		return id
	}
	outcome := func(f fixture, want domain.Outcome) {
		t.Helper()
		var got domain.Outcome
		if err := owner.QueryRow(ctx, `SELECT outcome FROM fix_records WHERE id=$1`, f.fixID.String()).Scan(&got); err != nil || got != want {
			t.Fatalf("outcome for %s = %s, %v, want %s", f.fixID, got, err, want)
		}
	}
	run := func(now time.Time) {
		t.Helper()
		if err := labeller.RunAt(ctx, now); err != nil {
			t.Fatal(err)
		}
	}
	known := seed("Unrelated day 40")
	job(known, confirmed.AddDate(0, 0, 40), "An unrelated visit")
	run(day90)
	outcome(known, domain.OutcomeHeld)
	// The late job opens after the first run, but on the same inclusive day 90.
	late := day90.Add(11 * time.Hour)
	job(known, late, "Repeated fault")
	model.fail = true
	if err := labeller.RunAt(ctx, late.Add(time.Minute)); err == nil {
		t.Fatal("synthetic provider failure was swallowed")
	}
	outcome(known, domain.OutcomeHeld)
	run(late.Add(2 * time.Minute))
	outcome(known, domain.OutcomeCallback)
	run(late.Add(3 * time.Minute))
	if model.calls != 3 {
		t.Fatalf("classified %d pairs including one retry, want 3", model.calls)
	}

	coverage := seed("Import only coverage")
	run(day90)
	outcome(coverage, domain.OutcomeUnknown)
	var key string
	if err := owner.QueryRow(ctx, `SELECT blob_key FROM documents WHERE id=$1`, coverage.doc).Scan(&key); err != nil {
		t.Fatal(err)
	}
	insertImport := func(kind, mode, status string) {
		t.Helper()
		runAsTenant(coverage, `INSERT INTO imports(id,tenant_id,kind,file_key,mode,status,requested_by,finished_at)
		 VALUES(uuidv7(),$1,$2,$3,$4,$5,$6,$7)`, coverage.tenant, kind, key, mode, status, coverage.user, day90)
	}
	insertImport("jobs", "dry_run", "done")
	insertImport("jobs", "apply", "failed")
	insertImport("sites", "apply", "done")
	run(day90.Add(time.Hour))
	outcome(coverage, domain.OutcomeUnknown)
	insertImport("jobs", "apply", "done")
	run(day90.Add(2 * time.Hour))
	outcome(coverage, domain.OutcomeHeld)

	// A historical same-asset job imported well after the outcome window still qualifies.
	history := seed("Late historical visit")
	run(day90)
	outcome(history, domain.OutcomeUnknown)
	job(history, confirmed.AddDate(0, 0, 21), "Repeated fault")
	run(day90.AddDate(0, 0, 12))
	outcome(history, domain.OutcomeCallback)

	lead := seed("Lead-pinned outcome")
	runSQL(t, ctx, owner, `UPDATE fix_records SET outcome='held',outcome_source='lead' WHERE id=$1`, lead.fixID.String())
	job(lead, confirmed.AddDate(0, 0, 21), "Repeated fault")
	callsBeforeLead := model.calls
	run(day90.AddDate(0, 0, 13))
	outcome(lead, domain.OutcomeHeld)
	if model.calls != callsBeforeLead {
		t.Fatal("the labeller revisited a lead decision")
	}

	updated := seed("Changed imported pair")
	jobID := job(updated, confirmed.AddDate(0, 0, 40), "Repeated fault")
	claim, err := repo.Claim(ctx, updated.tenantID, updated.fixID, day90)
	if err != nil || claim == nil {
		t.Fatalf("claim before import update: %v", err)
	}
	runAsTenant(updated, `UPDATE jobs SET opened_at=$2 WHERE id=$1`, jobID, day90.AddDate(0, 0, 1))
	if err := repo.Save(ctx, updated.tenantID, *claim, true, "Stale evidence", day90); err != nil {
		t.Fatal(err)
	}
	run(day90.Add(time.Hour))
	outcome(updated, domain.OutcomeUnknown)
	expired := seed("Expired callback claim")
	job(expired, confirmed.AddDate(0, 0, 35), "Repeated fault")
	claim, err = repo.Claim(ctx, expired.tenantID, expired.fixID, day90)
	if err != nil || claim == nil {
		t.Fatalf("claim before expiry: %v", err)
	}
	if err := repo.Save(ctx, expired.tenantID, *claim, false, "Expired evidence", day90.Add(5*time.Minute)); err != nil {
		t.Fatal(err)
	}
	run(day90.Add(6 * time.Minute))
	outcome(expired, domain.OutcomeCallback)

	changed := seed("Correct an existing machine label")
	changedJob := job(changed, confirmed.AddDate(0, 0, 35), "Repeated fault")
	run(day90)
	outcome(changed, domain.OutcomeCallback)
	runAsTenant(changed, `UPDATE jobs SET reported_fault='An unrelated visit' WHERE id=$1`, changedJob)
	run(day90.Add(time.Minute))
	outcome(changed, domain.OutcomeHeld)
	callsBeforeReplay := model.calls
	runAsTenant(changed, `UPDATE jobs SET reported_fault='An unrelated visit', resolution_notes='Imported notes' WHERE id=$1`, changedJob)
	run(day90.Add(2 * time.Minute))
	if model.calls != callsBeforeReplay {
		t.Fatal("job update with unchanged classification input called the classifier")
	}

	locked := seed("Job being updated")
	lockedJob := job(locked, confirmed.AddDate(0, 0, 35), "Repeated fault")
	if err := store.WithTenantTx(ctx, pool, locked.tenant, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `SELECT id FROM jobs WHERE id=$1 FOR UPDATE`, lockedJob); err != nil {
			return err
		}
		claimCtx, cancel := context.WithTimeout(ctx, time.Second)
		defer cancel()
		claim, err := repo.Claim(claimCtx, locked.tenantID, locked.fixID, day90)
		if err != nil || claim != nil {
			t.Errorf("claim during concurrent job edit = %+v, %v", claim, err)
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	run(day90)
	outcome(locked, domain.OutcomeCallback)
	future := seed("Multiple visits with one upcoming on day 90")
	job(future, confirmed.AddDate(0, 0, 40), "An unrelated visit")
	job(future, late, "Repeated fault")
	run(day90)
	outcome(future, domain.OutcomeHeld)
	run(late.Add(time.Minute))
	outcome(future, domain.OutcomeCallback)

	// The Azores repeat the first hour of local day 91 at the end of DST.
	// A visit in either instance of that hour is outside the callback window.
	azores, err := time.LoadLocation("Atlantic/Azores")
	if err != nil {
		t.Fatal(err)
	}
	day91 := time.Date(2026, 10, 25, 0, 30, 0, 0, time.UTC).In(azores)
	fold := seedAt("Day 91 begins with a repeated hour", azores.String(), day91.AddDate(0, 0, -91))
	job(fold, day91, "Repeated fault")
	run(day91.Add(time.Minute))
	outcome(fold, domain.OutcomeHeld)
}

type evidenceClassifier struct {
	calls int
	fail  bool
}

func (m *evidenceClassifier) ClassifyCallback(_ context.Context, input llm.CallbackInput) (llm.CallbackDecision, llm.TurnUsage, error) {
	m.calls++
	usage := llm.TurnUsage{Model: "synthetic", InputTokens: 5, OutputTokens: 5, CostUSD: .0001}
	if m.fail {
		m.fail = false
		return llm.CallbackDecision{}, usage, errors.New("synthetic provider failure")
	}
	return llm.CallbackDecision{Related: input.LaterFault == "Repeated fault", Rationale: "Compared the synthetic later visit with the original fix."}, usage, nil
}
