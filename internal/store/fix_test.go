package store_test

import (
	"errors"
	"net/http"
	"strings"
	"testing"

	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/store"
)

func TestCloseFixKeepsRecordsAndReplays(t *testing.T) {
	f := openFieldTest(t)
	ctx := t.Context()
	jobID := createFixJob(t, f)
	fixID, _ := domain.ParseFixRecordID("01999724-7596-7707-8a20-fd53f31d5d03")
	key, _ := domain.ParseIdempotencyKey("01999724-7596-7707-8a20-fd53f31d5d04")
	input := domain.FixClose{
		JobID: jobID, Key: key,
		Fix: domain.FixInput{ID: fixID, RootCause: "Broken belt", Action: "Replaced belt",
			PartsUsed:   []domain.FixPart{{PartNumber: "B-501", Quantity: 1}},
			Refrigerant: []domain.FixRefrigerant{{Refrigerant: "R410A", RecoveredLB: 1.25}}},
	}
	fix, status, err := f.app.CloseFix(ctx, f.tech, input, "close")
	if err != nil || status != http.StatusCreated || fix.ID != fixID || fix.SessionID != nil ||
		fix.Symptom != "Fan stops" || len(fix.PartsUsed) != 1 || !strings.Contains(fix.FSMSummary, "B-501") {
		t.Fatalf("close = %+v, %d, %v", fix, status, err)
	}
	job, err := f.app.Job(ctx, f.tech, jobID)
	if err != nil || job.Status != domain.JobClosed {
		t.Fatalf("closed job = %+v, %v", job, err)
	}
	replay, status, err := f.app.CloseFix(ctx, f.tech, input, "retry")
	if err != nil || status != http.StatusCreated || replay.ID != fix.ID {
		t.Fatalf("idempotency retry = %+v, %d, %v", replay, status, err)
	}
	input.Key = domain.IdempotencyKey{}
	replay, status, err = f.app.CloseFix(ctx, f.tech, input, "retry-entity")
	if err != nil || status != http.StatusOK || replay.ID != fix.ID {
		t.Fatalf("entity retry = %+v, %d, %v", replay, status, err)
	}
	input.Fix.Action = "Changed request"
	if _, _, err := f.app.CloseFix(ctx, f.tech, input, "different"); !errors.Is(err, domain.ErrIdempotencyMismatch) {
		t.Fatalf("mismatched close retry = %v", err)
	}
	if _, err := f.app.Fix(ctx, f.other, fixID); !errors.Is(err, domain.ErrNotFound) {
		t.Fatalf("another tenant read fix = %v", err)
	}
}

func createFixJob(t *testing.T, f fieldTest) domain.JobID {
	t.Helper()
	ctx := t.Context()
	siteID, _ := domain.ParseSiteID("01999724-7596-7707-8a20-fd53f31d5d01")
	assetID, _ := domain.ParseAssetID("01999724-7596-7707-8a20-fd53f31d5d02")
	jobID, _ := domain.ParseJobID("01999724-7596-7707-8a20-fd53f31d5d05")
	if _, _, err := f.app.CreateSite(ctx, f.tech, domain.SiteInput{ID: siteID, Name: "Synthetic site"}); err != nil {
		t.Fatal(err)
	}
	if _, _, err := f.app.CreateAsset(ctx, f.tech, domain.AssetInput{
		ID: assetID, SiteID: siteID, ManufacturerText: "Trane", ModelText: "YSC",
	}); err != nil {
		t.Fatal(err)
	}
	symptom := "Fan stops"
	if _, _, err := f.app.CreateJob(ctx, f.tech, domain.JobInput{ID: jobID, AssetID: &assetID, ReportedFault: &symptom}, "create"); err != nil {
		t.Fatal(err)
	}
	return jobID
}

func TestSessionFixAndLeadReview(t *testing.T) {
	f := openFieldTest(t)
	ctx := t.Context()
	jobID := createFixJob(t, f)
	sessionID, _ := domain.ParseSessionID("01999724-7596-7707-8a20-fd53f31d5d06")
	start, err := f.sessions.Start(ctx, f.tech, store.StartSession{
		ID: sessionID, JobID: jobID, Symptom: "Fan stops twice", Source: "typed",
	})
	if err != nil || start.ID != sessionID {
		t.Fatalf("start = %+v, %v", start, err)
	}
	fixID, _ := domain.ParseFixRecordID("01999724-7596-7707-8a20-fd53f31d5d03")
	recipe := domain.FixInput{ID: fixID, RootCause: "Loose mounting", Action: "Secured the mount"}
	if _, _, err := f.app.CloseFix(ctx, f.tech, domain.FixClose{JobID: jobID, Fix: recipe}, "without"); !errors.Is(err, domain.ErrInvalidTransition) {
		t.Fatalf("closed without the current session: %v", err)
	}
	fix, _, err := f.app.CloseFix(ctx, f.tech, domain.FixClose{SessionID: sessionID, Fix: recipe}, "with")
	if err != nil || fix.SessionID == nil || *fix.SessionID != sessionID || fix.Symptom != "Fan stops twice" {
		t.Fatalf("session close = %+v, %v", fix, err)
	}
	closed, err := f.sessions.Get(ctx, f.tech, sessionID)
	if err != nil || closed.Status != domain.SessionClosed || closed.Pending || closed.FollowUpAvailable {
		t.Fatalf("session after close = %+v, %v", closed, err)
	}
	newCause := "Worn mount"
	patch := domain.FixEdit{ID: fixID, Version: fix.Version, Patch: domain.FixPatch{RootCause: &newCause}}
	edited, err := f.app.EditFix(ctx, f.tech, patch, "own-edit")
	if err != nil || edited.RootCause != newCause || edited.Version != fix.Version+1 {
		t.Fatalf("own edit = %+v, %v", edited, err)
	}
	review := domain.FixReview{ID: fixID, Version: fix.Version, OutcomeOverride: domain.OutcomeHeld, Note: "Maintenance checked"}
	if _, err := f.app.ReviewFix(ctx, f.lead, review, "stale-lead"); !errors.Is(err, domain.ErrVersionMismatch) {
		t.Fatalf("stale review = %v", err)
	}
	review.Version = edited.Version
	reviewed, err := f.app.ReviewFix(ctx, f.lead, review, "review")
	if err != nil || reviewed.ReviewedBy == nil || *reviewed.ReviewedBy != f.lead.UserID ||
		reviewed.OutcomeSource == nil || *reviewed.OutcomeSource != domain.OutcomeLead || reviewed.Outcome != domain.OutcomeHeld {
		t.Fatalf("review = %+v, %v", reviewed, err)
	}
	patch.Version = reviewed.Version
	if _, err := f.app.EditFix(ctx, f.tech, patch, "after-review"); !errors.Is(err, domain.ErrForbidden) {
		t.Fatalf("technician edited a reviewed fix: %v", err)
	}
}

func TestCloseFixRollsBackWholeTransaction(t *testing.T) {
	f := openFieldTest(t)
	ctx := t.Context()
	jobID := createFixJob(t, f)
	_, err := f.owner.Exec(ctx, `CREATE FUNCTION simulate_ledger_error() RETURNS trigger LANGUAGE plpgsql AS
		$$BEGIN RAISE EXCEPTION 'synthetic ledger error'; END$$;
		CREATE TRIGGER simulate_ledger_error BEFORE INSERT ON refrigerant_log
		FOR EACH ROW EXECUTE FUNCTION simulate_ledger_error();`)
	if err != nil {
		t.Fatal(err)
	}
	fixID, _ := domain.ParseFixRecordID("01999724-7596-7707-8a20-fd53f31d5d03")
	key, _ := domain.ParseIdempotencyKey("01999724-7596-7707-8a20-fd53f31d5d04")
	input := domain.FixClose{JobID: jobID, Key: key, Fix: domain.FixInput{
		ID: fixID, RootCause: "Broken belt", Action: "Replaced belt",
		PartsUsed:   []domain.FixPart{{PartNumber: "B-501", Quantity: 1}},
		Refrigerant: []domain.FixRefrigerant{{Refrigerant: "R410A", RecoveredLB: 1}},
	}}
	if _, _, err := f.app.CloseFix(ctx, f.tech, input, "fail"); err == nil {
		t.Fatal("ledger error was not returned")
	}
	job, err := f.app.Job(ctx, f.tech, jobID)
	if err != nil || job.Status != domain.JobOpen {
		t.Fatalf("job modified after failed close = %+v, %v", job, err)
	}
	var count int
	if err := f.owner.QueryRow(ctx, `SELECT (SELECT count(*) FROM fix_records) +
		(SELECT count(*) FROM parts_used) + (SELECT count(*) FROM idempotency_keys)`).Scan(&count); err != nil || count != 0 {
		t.Fatalf("partial close records = %d, %v", count, err)
	}
	if _, err := f.owner.Exec(ctx, "DROP TRIGGER simulate_ledger_error ON refrigerant_log"); err != nil {
		t.Fatal(err)
	}
	if _, status, err := f.app.CloseFix(ctx, f.tech, input, "retry"); err != nil || status != http.StatusCreated {
		t.Fatalf("retry after rollback = %d, %v", status, err)
	}
}

func TestManualRepairMustNotCloseALaterVisit(t *testing.T) {
	f := openFieldTest(t)
	ctx := t.Context()
	id := createFixJob(t, f)
	job, err := f.app.Job(ctx, f.tech, id)
	if err != nil || job.AssetID == nil {
		t.Fatal("missing unit", err)
	}
	first, _ := domain.ParseFixRecordID("01999724-7596-7707-8a20-fd53f31d5de0")
	waiting, _ := domain.ParseFixRecordID("01999724-7596-7707-8a20-fd53f31d5de1")
	key, _ := domain.ParseIdempotencyKey("01999724-7596-7707-8a20-fd53f31d5de2")
	noFixes := 0
	previous := domain.FixClose{JobID: id, ExpectedAssetID: job.AssetID, ExpectedFixCount: &noFixes,
		Fix: domain.FixInput{ID: first, RootCause: "Dirty filter", Action: "Replaced filter"}}
	offline := domain.FixClose{JobID: id, Key: key, ExpectedAssetID: job.AssetID, ExpectedFixCount: &noFixes,
		Fix: domain.FixInput{ID: waiting, RootCause: "Debris", Action: "Cleared intake"}}
	if _, _, err := f.app.CloseFix(ctx, f.tech, previous, "second-phone"); err != nil {
		t.Fatal(err)
	}
	checkHandoff := func(id domain.FixRecordID, current bool) {
		t.Helper()
		report, err := f.app.Fix(ctx, f.tech, id)
		if err != nil {
			t.Fatal(err)
		}
		if report.CurrentForJob != current {
			t.Errorf("report %s: expected current_for_job=%t", id, current)
		}
	}
	checkHandoff(first, true)
	checkConflict := func(status domain.JobStatus) {
		t.Helper()
		_, _, err := f.app.CloseFix(ctx, f.tech, offline, "stale-replay")
		conflict, ok := errors.AsType[*domain.ConflictError](err)
		if !ok || conflict.Current == nil {
			t.Fatalf("missing confirmed repair in stale report conflict: %v", err)
		}
		summary, ok := conflict.Current.(domain.RepairConflict)
		if !ok || summary.JobID != id || summary.AssetID != *job.AssetID || summary.Status != status ||
			summary.ConfirmedAt.IsZero() || summary.RootCause != previous.Fix.RootCause || summary.Action != previous.Fix.Action {
			t.Fatalf("wrong repair comparison: %+v", conflict.Current)
		}
	}
	checkConflict(domain.JobClosed)
	closed, err := f.app.Job(ctx, f.tech, id)
	if err != nil {
		t.Fatal(err)
	}
	reopened, err := f.app.ReopenJob(ctx, f.lead, domain.JobAction{ID: id, Version: closed.Version}, "Airflow still poor", "reopen")
	if err != nil {
		t.Fatal(err)
	}
	if fix, status, err := f.app.CloseFix(ctx, f.tech, previous, "lost-response"); err != nil || status != http.StatusOK || fix.ID != first {
		t.Fatalf("accepted report must still replay: %+v, %d, %v", fix, status, err)
	}
	if _, _, err := f.app.CloseFix(ctx, f.other, offline, "other-tenant"); !errors.Is(err, domain.ErrNotFound) {
		t.Fatalf("other tenant replay = %v", err)
	}
	checkConflict(domain.JobInProgress)
	checkHandoff(first, false)
	current, err := f.app.Job(ctx, f.tech, id)
	if err != nil || current.Status != domain.JobInProgress || current.Version != reopened.Version {
		t.Fatalf("stale report changed the reopened job: %+v, %v", current, err)
	}
	if _, err := f.app.Fix(ctx, f.tech, waiting); !errors.Is(err, domain.ErrNotFound) {
		t.Fatalf("stale report saved: %v", err)
	}
	oneFix := 1
	offline.ExpectedFixCount = &oneFix
	for range 2 {
		fix, status, err := f.app.CloseFix(ctx, f.tech, offline, "reviewed")
		if err != nil || status != http.StatusCreated || fix.ID != waiting {
			t.Fatalf("reviewed repair = %+v, %d, %v", fix, status, err)
		}
	}
	detail, err := f.app.JobDetail(ctx, f.tech, id)
	if err != nil || detail.Status != domain.JobClosed || len(detail.FixRecordIDs) != 2 ||
		detail.FixRecordIDs[0] != waiting || detail.FixRecordIDs[1] != first {
		t.Fatalf("repair history = %+v, %v", detail, err)
	}
	checkHandoff(first, false)
	checkHandoff(waiting, true)
}

func TestManualRepairRequiresTheUnitReviewedOnThePhone(t *testing.T) {
	f := openFieldTest(t)
	ctx := t.Context()
	jobID := createFixJob(t, f)
	job, err := f.app.Job(ctx, f.tech, jobID)
	if err != nil || job.AssetID == nil {
		t.Fatal("missing unit", err)
	}
	otherUnit, _ := domain.ParseAssetID("01999724-7596-7707-8a20-fd53f31d5df0")
	fixID, _ := domain.ParseFixRecordID("01999724-7596-7707-8a20-fd53f31d5df1")
	key, _ := domain.ParseIdempotencyKey("01999724-7596-7707-8a20-fd53f31d5df2")
	input := domain.FixClose{
		JobID: jobID, ExpectedAssetID: &otherUnit, Key: key,
		Fix: domain.FixInput{ID: fixID, RootCause: "Filter", Action: "Replaced filter"},
	}
	if _, _, err := f.app.CloseFix(ctx, f.tech, input, "stale"); !errors.Is(err, domain.ErrConflict) {
		t.Fatalf("stale repair = %v", err)
	}
	if _, err := f.app.Fix(ctx, f.tech, fixID); !errors.Is(err, domain.ErrNotFound) {
		t.Fatalf("saved a repair for the wrong unit: %v", err)
	}
	input.ExpectedAssetID = job.AssetID
	if _, _, err := f.app.CloseFix(ctx, f.other, input, "different tenant"); !errors.Is(err, domain.ErrNotFound) {
		t.Fatalf("another tenant closed the job: %v", err)
	}
	for range 2 {
		fix, status, err := f.app.CloseFix(ctx, f.tech, input, "match")
		if err != nil || status != http.StatusCreated || fix.ID != fixID || fix.AssetID != *job.AssetID {
			t.Fatalf("correct repair = %+v, %d, %v", fix, status, err)
		}
	}
}

func TestOnlyCurrentHeldRepairCanSupportDiagnosis(t *testing.T) {
	f := openFieldTest(t)
	ctx := t.Context()
	id := createFixJob(t, f)
	job, err := f.app.Job(ctx, f.tech, id)
	if err != nil || job.AssetID == nil {
		t.Fatal("missing unit", err)
	}
	tenant := f.tech.TenantID
	var ids []domain.FixRecordID
	closeVisit := func(cause string) domain.FixRecordID {
		t.Helper()
		fix, _ := domain.ParseFixRecordID(uuidText(t, ctx, f.owner))
		count := len(ids)
		_, _, err := f.app.CloseFix(ctx, f.tech, domain.FixClose{JobID: id, ExpectedFixCount: &count, Fix: domain.FixInput{ID: fix, RootCause: cause, Action: "Replaced part"}}, "close")
		if err != nil {
			t.Fatal(err)
		}
		ids = append(ids, fix)
		return fix
	}
	check := func(want domain.FixRecordID) {
		t.Helper()
		found, err := f.sessions.BrainFixes(ctx, tenant, nil, *job.AssetID, "")
		if err != nil {
			t.Fatal(err)
		}
		reloaded, err := f.sessions.BrainFixByIDsForUnit(ctx, tenant, nil, *job.AssetID, ids)
		if err != nil {
			t.Fatal(err)
		}
		for _, result := range [][]store.BrainFix{found, reloaded} {
			if want == (domain.FixRecordID{}) {
				if len(result) != 0 {
					t.Errorf("untrusted fix in sources: %+v", result)
				}
			} else if len(result) != 1 || result[0].ID != want {
				t.Errorf("wrong fix in sources: %+v", result)
			} else {
				_, meta := result[0].Source()
				if meta.Text != result[0].RootCause+"\nReplaced part\n"+result[0].Symptom {
					t.Errorf("missing repair evidence: %+v", meta)
				}
			}
		}
		history, err := f.sessions.BrainHistory(ctx, tenant, *job.AssetID)
		if err != nil || len(history) != 1 {
			t.Fatalf("history = %+v, %v", history, err)
		}
		h := history[0]
		if want == (domain.FixRecordID{}) {
			if h.FixID != nil || h.Action != "" || h.RootCause != "" {
				t.Errorf("untrusted repair in history: %+v", h)
			}
		} else if h.FixID == nil || *h.FixID != want {
			t.Errorf("wrong repair in history: %+v", h)
		}
	}
	var none domain.FixRecordID
	first := closeVisit("First cause")
	check(none)
	label := func(fix domain.FixRecordID, outcome string) {
		runSQL(t, ctx, f.owner, "UPDATE fix_records SET outcome=$2,outcome_source='lead' WHERE id=$1", fix.String(), outcome)
	}
	label(first, "held")
	check(first)
	closed, err := f.app.Job(ctx, f.tech, id)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := f.app.ReopenJob(ctx, f.lead, domain.JobAction{ID: id, Version: closed.Version}, "Continue inspection", "reopen"); err != nil {
		t.Fatal(err)
	}
	check(none)
	second := closeVisit("Corrected cause")
	check(none)
	for _, outcome := range []string{"unknown", "callback"} {
		label(second, outcome)
		check(none)
	}
	label(second, "held")
	check(second)
	wrongAsset, _ := domain.ParseAssetID(uuidText(t, ctx, f.owner))
	wrongModel, _ := domain.ParseEquipmentModelID(uuidText(t, ctx, f.owner))
	if result, err := f.sessions.BrainFixByIDsForUnit(ctx, tenant, nil, wrongAsset, ids); err != nil || len(result) != 0 {
		t.Fatalf("prior source on another asset: %+v %v", result, err)
	}
	if result, err := f.sessions.BrainFixByIDsForUnit(ctx, tenant, &wrongModel, *job.AssetID, ids); err != nil || len(result) != 0 {
		t.Fatalf("prior source on another model: %+v %v", result, err)
	}
}

func TestConfirmedSameFaultReopen(t *testing.T) {
	f := openFieldTest(t)
	ctx := t.Context()
	id := createFixJob(t, f)
	fixID, _ := domain.ParseFixRecordID(uuidText(t, ctx, f.owner))
	if _, _, err := f.app.CloseFix(ctx, f.tech, domain.FixClose{JobID: id, Fix: domain.FixInput{ID: fixID, RootCause: "Belt", Action: "Replaced belt"}}, "close"); err != nil {
		t.Fatal(err)
	}
	job, err := f.app.Job(ctx, f.tech, id)
	if err != nil {
		t.Fatal(err)
	}
	key, _ := domain.ParseIdempotencyKey(uuidText(t, ctx, f.owner))
	input := domain.JobAction{ID: id, Version: job.Version, Key: key, SameFault: true}
	reason := "Fan stopped again"
	if _, err := f.app.ReopenJob(ctx, f.tech, input, reason, "denied"); !errors.Is(err, domain.ErrForbidden) {
		t.Fatalf("tech reopen = %v", err)
	}
	runSQL(t, ctx, f.owner, "UPDATE fix_records SET confirmed_at=now()-interval '92 days' WHERE id=$1", fixID.String())
	if _, err := f.app.ReopenJob(ctx, f.lead, input, reason, "late"); !errors.Is(err, domain.ErrValidation) {
		t.Fatalf("outside window = %v", err)
	}
	runSQL(t, ctx, f.owner, "UPDATE fix_records SET confirmed_at=now()-interval '17 days' WHERE id=$1", fixID.String())
	for range 2 {
		if _, err := f.app.ReopenJob(ctx, f.lead, input, reason, "return"); err != nil {
			t.Fatal(err)
		}
	}
	input.SameFault = false
	if _, err := f.app.ReopenJob(ctx, f.lead, input, reason, "changed"); !errors.Is(err, domain.ErrIdempotencyMismatch) {
		t.Fatalf("changed confirmation = %v", err)
	}
	fix, err := f.app.Fix(ctx, f.lead, fixID)
	if err != nil || fix.Outcome != domain.OutcomeCallback || fix.OutcomeSource == nil || *fix.OutcomeSource != domain.OutcomeLead {
		t.Fatalf("same fault = %+v %v", fix, err)
	}
	if fix.ReviewedAt != nil || fix.ReviewedBy != nil {
		t.Fatal("identifying a callback must not mark the report as reviewed")
	}
	var count int
	if err := f.owner.QueryRow(ctx, "SELECT count(*) FROM audit_log WHERE subject_id=$1 AND action='job_reopened' AND detail->>'callback_fix_id'=$2", id.String(), fixID.String()).Scan(&count); err != nil || count != 1 {
		t.Fatalf("audits = %d %v", count, err)
	}
}
