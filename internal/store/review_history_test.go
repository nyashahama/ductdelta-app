package store_test

import (
	"encoding/json"
	"errors"
	"strings"
	"testing"

	"github.com/nyashahama/ductdelta-app/internal/auth"
	"github.com/nyashahama/ductdelta-app/internal/domain"
)

func TestReviewHistorySeparatesCoachingAndPrivateEvidence(t *testing.T) {
	f := openFieldTest(t)
	ctx := t.Context()
	id, _ := domain.ParseFixRecordID(uuidText(t, ctx, f.owner))
	fix, _, err := f.app.CloseFix(ctx, f.tech, domain.FixClose{
		JobID: createFixJob(t, f),
		Fix:   domain.FixInput{ID: id, RootCause: "Worn cover", Action: "Replaced cover"},
	}, "close")
	if err != nil {
		t.Fatal(err)
	}
	key, _ := domain.ParseIdempotencyKey(uuidText(t, ctx, f.owner))
	minutes := 7
	input := domain.FixReview{ID: id, Version: fix.Version, Key: key, OutcomeOverride: domain.OutcomeHeld}
	if _, err := f.app.ReviewFix(ctx, f.lead, input, "no-evidence"); !errors.Is(err, domain.ErrValidation) {
		t.Fatalf("outcome without evidence: %v", err)
	}
	input.Note = "Manager confirmed by phone"
	teamNote := "Photograph the serial label on arrival."
	input.TeamNote = &teamNote
	input.Minutes = &minutes
	for _, n := range []int{-1, 1441} {
		bad := input
		bad.Minutes = &n
		if _, err := f.app.ReviewFix(ctx, f.lead, bad, "bad-minutes"); !errors.Is(err, domain.ErrValidation) {
			t.Fatalf("minutes %d: %v", n, err)
		}
	}
	bad := input
	tooLong := strings.Repeat("x", 1001)
	bad.TeamNote = &tooLong
	if _, err := f.app.ReviewFix(ctx, f.lead, bad, "long-advice"); !errors.Is(err, domain.ErrValidation) {
		t.Fatalf("long coaching: %v", err)
	}
	for range 2 {
		got, err := f.app.ReviewFix(ctx, f.lead, input, "review")
		if err != nil || got.TeamNote != teamNote || got.Version != fix.Version+1 {
			t.Fatalf("review: %+v %v", got, err)
		}
	}
	changed := input
	changed.Minutes = nil
	if _, err := f.app.ReviewFix(ctx, f.lead, changed, "different"); !errors.Is(err, domain.ErrIdempotencyMismatch) {
		t.Fatalf("changed time: %v", err)
	}
	rows, err := f.app.ReviewHistory(ctx, f.lead, id)
	if err != nil || len(rows) != 1 || rows[0].Note != input.Note || rows[0].TeamNote != teamNote ||
		rows[0].Minutes == nil || *rows[0].Minutes != 7 || rows[0].Reviewer == "" || rows[0].Decision != domain.OutcomeHeld {
		t.Fatalf("review history: %+v %v", rows, err)
	}
	if _, err := f.app.ReviewHistory(ctx, f.tech, id); !errors.Is(err, domain.ErrForbidden) {
		t.Fatalf("tech read lead notes: %v", err)
	}
	other := f.other
	other.Role = auth.Lead
	if entries, err := f.app.ReviewHistory(ctx, other, id); err != nil || len(entries) != 0 {
		t.Fatalf("foreign history: %+v %v", entries, err)
	}
	public, err := f.app.Fix(ctx, f.tech, id)
	wire, _ := json.Marshal(public)
	if err != nil || public.TeamNote != teamNote || strings.Contains(string(wire), input.Note) ||
		strings.Contains(public.FSMSummary, teamNote) || strings.Contains(public.FSMSummary, input.Note) {
		t.Fatalf("report mixed private, team and service notes: %+v %v", public, err)
	}
	preserved, err := f.app.ReviewFix(ctx, f.lead, domain.FixReview{ID: id, Version: public.Version}, "no-change")
	if err != nil || preserved.TeamNote != teamNote {
		t.Fatalf("legacy reviewer erased a field note: %+v %v", preserved, err)
	}
	empty := ""
	// An explicit later removal retires coaching without destroying evidence.
	_, err = f.app.ReviewFix(ctx, f.lead, domain.FixReview{ID: id, Version: preserved.Version, TeamNote: &empty, Note: "Retired coaching"}, "retire")
	if err != nil {
		t.Fatal(err)
	}
	rows, err = f.app.ReviewHistory(ctx, f.lead, id)
	if err != nil || len(rows) != 3 || rows[0].Minutes != nil || rows[1].TeamNote != teamNote {
		t.Fatalf("wrong review ordering: %+v %v", rows, err)
	}
	public, err = f.app.Fix(ctx, f.tech, id)
	if err != nil || public.TeamNote != "" {
		t.Fatalf("stale coaching: %+v %v", public, err)
	}
}

func TestEditedRepairNeedsFreshEvidenceBeforeItCanSupportADiagnosis(t *testing.T) {
	f := openFieldTest(t)
	ctx := t.Context()
	id, _ := domain.ParseFixRecordID(uuidText(t, ctx, f.owner))
	report, _, err := f.app.CloseFix(ctx, f.tech, domain.FixClose{
		JobID: createFixJob(t, f),
		Fix:   domain.FixInput{ID: id, RootCause: "Loose fastener", Action: "Tightened fastener"},
	}, "close")
	if err != nil {
		t.Fatal(err)
	}
	trusted := func(want int) {
		t.Helper()
		got, err := f.sessions.BrainFixByIDsForUnit(ctx, f.tech.TenantID, nil, report.AssetID, []domain.FixRecordID{id})
		if err != nil || len(got) != want {
			t.Fatalf("expected %d trusted repairs; got %+v, %v", want, got, err)
		}
	}
	advice := "Check the fastener"
	approved, err := f.app.ReviewFix(ctx, f.lead, domain.FixReview{ID: id, Version: report.Version,
		OutcomeOverride: domain.OutcomeHeld, Note: "Confirmed old repair", TeamNote: &advice}, "review")
	if err != nil {
		t.Fatal(err)
	}
	trusted(1)
	same, err := f.app.EditFix(ctx, f.lead, domain.FixEdit{ID: id, Version: approved.Version,
		Patch: domain.FixPatch{Action: &approved.Action}}, "unchanged")
	if err != nil {
		t.Fatal(err)
	}
	trusted(1)
	newParts := []domain.FixPart{{PartNumber: "NEW-2", Quantity: 2}}
	input := domain.FixEdit{ID: id, Version: same.Version, Patch: domain.FixPatch{PartsUsed: &newParts}}
	changed, err := f.app.EditFix(ctx, f.lead, input, "changed")
	if err != nil {
		t.Fatal(err)
	}
	trusted(0)
	if changed.Outcome != domain.OutcomeUnknown || changed.ReviewedAt != nil || changed.TeamNote != "" ||
		changed.Version != same.Version+1 {
		t.Fatalf("carried old approval into amended report: %+v", changed)
	}
	input.Version = changed.Version
	if _, err := f.app.EditFix(ctx, f.tech, input, "technician"); !errors.Is(err, domain.ErrForbidden) {
		t.Fatalf("author regained edit access: %v", err)
	}
	callback, err := f.app.ReviewFix(ctx, f.lead, domain.FixReview{ID: id, Version: changed.Version,
		OutcomeOverride: domain.OutcomeCallback, Note: "Same problem returned"}, "callback")
	if err != nil {
		t.Fatal(err)
	}
	other := "Fastener missing"
	updated, err := f.app.EditFix(ctx, f.lead, domain.FixEdit{ID: id, Version: callback.Version,
		Patch: domain.FixPatch{RootCause: &other}}, "change-again")
	if err != nil || updated.Outcome != domain.OutcomeCallback || updated.ReviewedAt != nil {
		t.Fatalf("editing erased the return: %+v %v", updated, err)
	}
	trusted(0)
}
