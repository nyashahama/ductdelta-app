package web

import (
	_ "embed"
	"encoding/json"
	"strings"
	"testing"

	"github.com/nyashahama/ductdelta-app/internal/domain"
)

// The phone runs the same cases before a repair can enter the offline queue.
//
//go:embed testdata/service-verification.json
var verificationCases []byte

func TestVerificationConflict(t *testing.T) {
	var samples struct{ NoCheck, Placeholder, Checked []string }
	if err := json.Unmarshal(verificationCases, &samples); err != nil {
		t.Fatal(err)
	}
	for _, check := range append(samples.NoCheck, samples.Placeholder...) {
		for _, reading := range []string{"", "Repair check (step 1, ref 1): 3 A before, 2 A after.\n"} {
			notes := reading + "Verification: " + check
			fix := domain.FixInput{Action: "Inspected cover", Notes: &notes, ServiceResult: domain.ServiceRestored}
			if err := fix.ServiceResult.Validate(&notes); err == nil {
				t.Errorf("%q accepted as proof of restoration", notes)
			}
			if update := renderedCustomerUpdate(t, fix); update != "Work performed: Inspected cover" {
				t.Errorf("%q became a customer claim: %s", notes, update)
			}
		}
	}
	for _, check := range samples.NoCheck {
		notes := "Verification: " + check
		if err := domain.ServiceUnverified.Validate(&notes); err != nil {
			t.Errorf("reason %q failed: %v", check, err)
		}
	}
	for _, check := range samples.Placeholder {
		notes := "Verification: " + check
		if err := domain.ServiceUnverified.Validate(&notes); err == nil {
			t.Errorf("%q recorded without a reason", check)
		}
	}
	for _, check := range samples.Checked {
		notes := "Verification: " + check
		if err := domain.ServiceRestored.Validate(&notes); err != nil {
			t.Errorf("valid result %q failed: %v", check, err)
		}
		fix := domain.FixInput{Action: "Secured cover", Notes: &notes, ServiceResult: domain.ServiceRestored}
		if update := renderedCustomerUpdate(t, fix); !strings.Contains(update, "was working") {
			t.Errorf("%q missing from customer result: %s", check, update)
		}
	}
}

func renderedCustomerUpdate(t *testing.T, input domain.FixInput) string {
	t.Helper()
	fix := domain.ConfirmedFix{FixInput: input, CurrentForJob: true, FSMSummary: "Internal office notes"}
	var body strings.Builder
	if err := fixConfirmation(fix, fixFormData{}, false, nil, nil).Render(t.Context(), &body); err != nil {
		t.Fatal(err)
	}
	_, rest, found := strings.Cut(body.String(), `<pre id="customer-summary">`)
	update, _, closed := strings.Cut(rest, "</pre>")
	if !found || !closed {
		t.Fatal("Missing customer update")
	}
	return update
}
