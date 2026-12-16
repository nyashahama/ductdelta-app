package store_test

import (
	"errors"
	"testing"

	"github.com/nyashahama/ductdelta-app/internal/auth"
	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/store"
)

func TestReviewQueueKeepsReviewStateSeparateFromOutcome(t *testing.T) {
	f := openFieldTest(t)
	ctx := t.Context()
	filter := domain.ReviewFilter{Limit: 10}
	if _, err := f.app.ReviewQueue(ctx, f.tech, filter); !errors.Is(err, domain.ErrForbidden) {
		t.Fatalf("technician saw company queue: %v", err)
	}
	job := createFixJob(t, f)
	sid, _ := domain.ParseSessionID("01999724-7596-7707-8a20-fd53f31d5d06")
	start, err := f.sessions.Start(ctx, f.tech, store.StartSession{ID: sid, JobID: job, Symptom: "Fan stops", Source: "typed"})
	if err != nil || start.Lease == nil {
		t.Fatalf("start: %v", err)
	}
	qid, _ := domain.ParseLeadRequestID("01999724-7596-7707-8a20-fd53f31d5d07")
	if _, _, err := f.sessions.AskLead(ctx, f.tech, sid, domain.LeadQuestion{
		ID: qid, RecipientID: f.lead.UserID, Question: "Check the belt?",
	}, "ask"); err != nil {
		t.Fatal(err)
	}
	card := domain.StepCardPayload{PayloadVersion: domain.PayloadVersion{V: 1}, StepNumber: 1,
		Card: domain.StepCard{Kind: domain.StepAsk, Title: "More evidence needed"}, Validation: domain.CardValidation{UnverifiedClaims: true}}
	if won, err := f.sessions.Publish(ctx, f.tech.TenantID, sid, *start.Lease, card); err != nil || !won {
		t.Fatalf("publish: %v", err)
	}
	fixID, _ := domain.ParseFixRecordID("01999724-7596-7707-8a20-fd53f31d5d08")
	fix, _, err := f.app.CloseFix(ctx, f.tech, domain.FixClose{SessionID: sid,
		Fix: domain.FixInput{ID: fixID, RootCause: "Bent bracket", Action: "Secured bracket"}}, "close")
	if err != nil {
		t.Fatal(err)
	}
	otherJob, _ := domain.ParseJobID(uuidText(t, ctx, f.owner))
	ref, fault := "WO-430", "Vent issue"
	if _, _, err := f.app.CreateJob(ctx, f.lead, domain.JobInput{ID: otherJob, AssignedTo: &f.tech.UserID,
		ExternalRef: &ref, ReportedFault: &fault, AssetID: &fix.AssetID}, "repeat"); err != nil {
		t.Fatal(err)
	}
	notes := "Verification: worked on test"
	otherID, _ := domain.ParseFixRecordID(uuidText(t, ctx, f.owner))
	if _, _, err := f.app.CloseFix(ctx, f.tech, domain.FixClose{JobID: otherJob,
		Fix: domain.FixInput{ID: otherID, RootCause: "Loose vent", Action: "Replaced vent", Notes: &notes}}, "close"); err != nil {
		t.Fatal(err)
	}
	queue := func(p auth.Principal, filter domain.ReviewFilter, count int) []domain.ReviewItem {
		t.Helper()
		rows, err := f.app.ReviewQueue(ctx, p, filter)
		if err != nil || len(rows) != count {
			t.Fatalf("filter %+v returned %+v (want %d): %v", filter, rows, count, err)
		}
		return rows
	}
	foreign := f.other
	foreign.Role = auth.Lead
	queue(foreign, filter, 0)
	first := queue(f.lead, domain.ReviewFilter{Limit: 1}, 1)[0]
	if first.ID != fixID || first.Reviewer != "" || !first.Unanswered || !first.Withheld || first.CheckNote ||
		first.Site != "Synthetic site" || first.Unit != "Trane YSC" || first.Technician == "" || first.AgeDays != 0 {
		t.Fatalf("first repair: %+v", first)
	}
	second := queue(f.lead, domain.ReviewFilter{Limit: 1, After: first.ReviewCursor}, 1)[0]
	if second.ID != otherID || !second.CheckNote || !second.Repeat || second.Unanswered || second.Withheld {
		t.Fatalf("repeat: %+v", second)
	}
	queue(f.lead, domain.ReviewFilter{Limit: 5, After: second.ReviewCursor}, 0)
	review := domain.FixReview{ID: fixID, Version: fix.Version, Note: "Read the report"}
	if _, err := f.app.ReviewFix(ctx, f.lead, review, "stale"); !errors.Is(err, domain.ErrVersionMismatch) {
		t.Fatalf("accepted review after the unit was revisited: %v", err)
	}
	current, err := f.app.Fix(ctx, f.lead, fixID)
	if err != nil {
		t.Fatal(err)
	}
	review.Version = current.Version
	if _, err := f.app.ReviewFix(ctx, f.lead, review, "review"); err != nil {
		t.Fatal(err)
	}
	ordered := queue(f.lead, filter, 2)
	if ordered[0].ID != otherID || ordered[1].ID != fixID || ordered[1].Reviewer == "" || ordered[1].Outcome != domain.OutcomePending {
		t.Fatalf("reviewed and pending: %+v", ordered)
	}
	yes := true
	queue(f.lead, domain.ReviewFilter{Limit: 5, Search: "wo-430"}, 1)
	queue(f.lead, domain.ReviewFilter{Limit: 5, Search: "%"}, 0)
	queue(f.lead, domain.ReviewFilter{Limit: 5, Reviewed: &yes, Outcome: domain.OutcomePending}, 1)
	queue(f.lead, domain.ReviewFilter{Limit: 5, Reviewed: &yes, Outcome: domain.OutcomeHeld}, 0)
}
