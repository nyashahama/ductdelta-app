package web

import (
	"net/url"
	"testing"

	"github.com/nyashahama/ductdelta-app/internal/domain"
)

func TestDiagnosisDraftNeverConfirmsSuggestedWork(t *testing.T) {
	data := fieldSessionData{
		State: domain.State{Status: domain.SessionConcluded, Awaiting: &domain.Awaiting{CardSeq: 4}, Conclusion: &domain.Conclusion{Cause: "Worn belt", Action: "Replace belt and check rotation", Parts: []domain.SuggestedPart{{PartNumber: "B1"}}}},
		Events: []domain.Event{
			{Seq: 4, Kind: domain.EventStepCard, Payload: []byte(`{"v":1,"card":{"kind":"conclude","conclusion":{"cause":"Worn belt"},"citations":[{"source":"page","id":"manual","verified":true}]},"validation":{"evidence_reviewed":true}}`)},
			{Seq: 5, Kind: domain.EventConclusionAccepted, Payload: []byte(`{"v":1,"card_seq":4}`)},
		},
	}
	draft := diagnosisFixDraft(data)
	if draft.RootCause != "Worn belt" || draft.Action != "" || len(draft.PartsUsed) != 0 || len(draft.FaultCodes) != 0 {
		t.Fatalf("accepted cause is the only prefilled evidence: %+v", draft)
	}
	data.Events = data.Events[:1]
	blank := diagnosisFixDraft(data)
	if blank.RootCause != "" || blank.FaultCodes == nil || blank.PartsUsed == nil {
		t.Fatalf("unaccepted finding should return an empty form: %+v", blank)
	}
}

func TestCloseRequiresVerificationWithoutDuplicatingItOnRetry(t *testing.T) {
	notes := "Original"
	form := fixFormData{Fix: domain.FixInput{Notes: &notes, Action: "Changed belt"}}
	if _, err := form.confirmedFix(); err == nil {
		t.Fatal("closed without verification")
	}
	form.Reason = "Unable to run with site power off"
	if _, err := form.confirmedFix(); err == nil {
		t.Fatal("a verification note alone cannot decide whether service was restored")
	}
	form.Fix.ServiceResult = domain.ServiceRestored
	if _, err := form.confirmedFix(); err == nil {
		t.Fatal("reason for no check cannot also confirm restored service")
	}
	form.Fix.ServiceResult = domain.ServiceUnverified
	for range 2 {
		fix, err := form.confirmedFix()
		if err != nil || textValue(fix.Notes) != "Verification: Unable to run with site power off\nOriginal" || textValue(form.Fix.Notes) != "Original" {
			t.Fatalf("confirmation: %+v %v", fix, err)
		}
	}
	form.TestResult = "Fan ran quietly"
	form.Fix.ServiceResult = domain.ServiceRestored
	fix, err := form.confirmedFix()
	if err != nil || textValue(fix.Notes) != "Verification: Fan ran quietly\nOriginal" {
		t.Fatalf("restored report used the reason: %+v %v", fix, err)
	}
	form.Existing = true
	checked := "Repair check (step 4, ref 9): 3 A before, 2 A after.\nVerification: Old result\nInternal"
	form.Fix.Notes = &checked
	fix, err = form.confirmedFix()
	if err != nil || textValue(fix.Notes) != "Repair check (step 4, ref 9): 3 A before, 2 A after.\nVerification: Fan ran quietly\nInternal" {
		t.Fatalf("edited evidence: %+v %v", fix, err)
	}
}

func TestMissingQuantityPreservesOtherEntriesForRetry(t *testing.T) {
	form, err := parseFixLedger(fixFormData{TestResult: "No vibration"}, url.Values{
		"part_number": {"B1", "B2"}, "part_description": {"", ""}, "part_quantity": {"", "2"},
		"refrigerant": {"R410A"}, "recovered_lb": {"0"}, "charged_lb": {"1"},
	})
	if err == nil || len(form.Fix.PartsUsed) != 2 || len(form.Fix.Refrigerant) != 1 || form.TestResult != "No vibration" {
		t.Fatalf("retry lost data: %+v %v", form, err)
	}
}
