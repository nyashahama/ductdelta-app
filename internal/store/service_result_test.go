package store_test

import (
	"errors"
	"strings"
	"testing"

	"github.com/nyashahama/ductdelta-app/internal/domain"
)

func TestServiceResultNeedsExplicitEvidenceAndSurvivesReplay(t *testing.T) {
	legacy := "Verification: Site locked. No test possible."
	old := domain.FixInput{ServiceResult: domain.ServiceRestored, Notes: &legacy, Action: "Inspected panel"}
	if strings.Contains(old.CustomerUpdate(), "working") {
		t.Fatal("old contradictory report made a customer claim")
	}
	summary := domain.FormatFSMSummary(domain.FixRecord{
		ServiceResult: old.ServiceResult, Notes: legacy, Action: old.Action,
	}, domain.Asset{}, nil, nil, "")
	if strings.Contains(summary, "Repaired and checked") || !strings.Contains(summary, legacy) {
		t.Fatalf("old contradictory handoff: %s", summary)
	}
	ctx := t.Context()
	f := openFieldTest(t)
	id := createFixJob(t, f)
	fixID, _ := domain.ParseFixRecordID(uuidText(t, ctx, f.owner))
	key, _ := domain.ParseIdempotencyKey(uuidText(t, ctx, f.owner))
	input := domain.FixClose{JobID: id, Key: key, Fix: domain.FixInput{ID: fixID, RootCause: "Worn bearing", Action: "Changed bearing"}}
	for _, test := range []struct {
		result domain.ServiceResult
		notes  string
	}{
		{"held", "Verification: Ran normally"}, {"restored", ""}, {"restored", "Private fault notes"}, {"unverified", "Verification:    "},
		{"unverified", "Repair check (step 1, ref 1): 3 A before, 2 A after."},
		{"restored", "Verification: Site locked. No test possible."},
		{"restored", "Verification: Not tested"},
		{"restored", "Verification: Not tested, site locked"},
		{"restored", "Verification: Test failed."},
		{"restored", "Repair check (step 1, ref 1): 3 A before, 2 A after.\nVerification: Unit still not working."},
		{"unverified", "Verification: N/A"},
		{"restored", "Repair check (step 1, ref 1): 3 A before, 2 A after.\nVerification: Unable to verify."},
	} {
		input.Fix.ServiceResult = test.result
		input.Fix.Notes = &test.notes
		if _, _, err := f.app.CloseFix(ctx, f.tech, input, "invalid"); !errors.Is(err, domain.ErrValidation) {
			t.Fatalf("accepted %+v: %v", test, err)
		}
	}
	notes := "Verification: Ran normally\nPrivate fault notes"
	input.Fix.ServiceResult = domain.ServiceRestored
	input.Fix.Notes = &notes
	for range 2 {
		fix, _, err := f.app.CloseFix(ctx, f.tech, input, "save")
		if err != nil || fix.ServiceResult != domain.ServiceRestored || !strings.Contains(fix.FSMSummary, "Repaired and checked") {
			t.Fatalf("receipt: %+v %v", fix, err)
		}
	}
	input.Fix.ServiceResult = domain.ServiceUnverified
	if _, _, err := f.app.CloseFix(ctx, f.tech, input, "changed-replay"); !errors.Is(err, domain.ErrIdempotencyMismatch) {
		t.Fatalf("changed result replay: %v", err)
	}
	fix, err := f.app.Fix(ctx, f.tech, fixID)
	if err != nil || fix.ServiceResult != domain.ServiceRestored || fix.Outcome != domain.OutcomePending || strings.Contains(fix.CustomerUpdate(), "Private") || !strings.Contains(fix.CustomerUpdate(), "working") {
		t.Fatalf("read report: %+v %v", fix, err)
	}
	if _, err := f.app.Fix(ctx, f.other, fixID); !errors.Is(err, domain.ErrNotFound) {
		t.Fatalf("tenant access: %v", err)
	}
	edit := domain.FixEdit{ID: fix.ID, Version: fix.Version}
	edit.Patch.Notes = domain.FieldChange[string]{Present: true}
	amended, err := f.app.EditFix(ctx, f.tech, edit, "remove-evidence")
	if err != nil || amended.ServiceResult != "" || strings.Contains(amended.CustomerUpdate(), "working") {
		t.Fatalf("removed evidence still advertised: %+v %v", amended, err)
	}
	edit.Version = amended.Version
	unverified := domain.ServiceUnverified
	edit.Patch.ServiceResult = &unverified
	if _, err := f.app.EditFix(ctx, f.tech, edit, "missing-reason"); !errors.Is(err, domain.ErrValidation) {
		t.Fatalf("no reason: %v", err)
	}
	reason := "Verification: No power available at the site"
	edit.Patch.Notes.Value = &reason
	amended, err = f.app.EditFix(ctx, f.tech, edit, "correct")
	if err != nil || amended.ServiceResult != domain.ServiceUnverified || strings.Contains(amended.CustomerUpdate(), "power") || !strings.Contains(amended.CustomerUpdate(), "unable to verify") {
		t.Fatalf("unverified correction: %+v %v", amended, err)
	}
	edit.Version = amended.Version
	restored := domain.ServiceRestored
	edit.Patch.ServiceResult = &restored
	unchanged := "Verification: No power available at the site\nOther office notes"
	edit.Patch.Notes.Value = &unchanged
	if _, err := f.app.EditFix(ctx, f.tech, edit, "same-evidence"); !errors.Is(err, domain.ErrValidation) {
		t.Fatalf("changed result used the same reason: %v", err)
	}
	rechecked := "Verification: No vibration on restart"
	edit.Patch.Notes.Value = &rechecked
	checked, err := f.app.EditFix(ctx, f.tech, edit, "rechecked")
	if err != nil || checked.ServiceResult != restored || !strings.Contains(checked.CustomerUpdate(), "working") {
		t.Fatalf("new check: %+v %v", checked, err)
	}
}
