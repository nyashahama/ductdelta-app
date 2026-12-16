package domain

import (
	_ "embed"
	"encoding/json"
	"strings"
	"testing"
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
			fix := FixInput{Action: "Inspected cover", Notes: &notes, ServiceResult: ServiceRestored}
			if err := fix.ServiceResult.Validate(&notes); err == nil {
				t.Errorf("%q accepted as proof of restoration", notes)
			}
			if strings.Contains(fix.CustomerUpdate(), "was working") {
				t.Errorf("%q became a customer claim", notes)
			}
		}
	}
	for _, check := range samples.NoCheck {
		notes := "Verification: " + check
		if err := ServiceUnverified.Validate(&notes); err != nil {
			t.Errorf("reason %q failed: %v", check, err)
		}
	}
	for _, check := range samples.Placeholder {
		notes := "Verification: " + check
		if err := ServiceUnverified.Validate(&notes); err == nil {
			t.Errorf("%q recorded without a reason", check)
		}
	}
	for _, check := range samples.Checked {
		notes := "Verification: " + check
		if err := ServiceRestored.Validate(&notes); err != nil {
			t.Errorf("valid result %q failed: %v", check, err)
		}
	}
}
