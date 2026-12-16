package domain

import (
	"errors"
	"strings"
	"testing"
	"unicode/utf8"
)

func TestFormatFSMSummary(t *testing.T) {
	fix := FixRecord{Symptom: "Fan runs, no cooling", RootCause: "Worn contacts", Action: "Replaced contactor",
		FaultCodes: []string{"E33", "E34"}, Notes: "Restart tested.\nOperating normally."}
	asset := Asset{ManufacturerText: "Carrier", ModelText: "48TC", Serial: "synthetic"}
	parts := []PartUsed{{PartNumber: "P-1", Description: "Contactor", Quantity: 1}, {PartNumber: "B-2", Quantity: 0.5}}
	refrigerant := []RefrigerantEntry{{Refrigerant: "R-410A", RecoveredLB: 1.25, ChargedLB: 2}}
	want := "Unit: Carrier 48TC (S/N synthetic)\nSymptom: Fan runs, no cooling\nFault codes: E33, E34\n" +
		"Root cause: Worn contacts\nAction taken: Replaced contactor\nParts used: P-1 (Contactor) x1; B-2 x0.5\n" +
		"Refrigerant: R-410A recovered 1.25 lb / charged 2 lb\nNotes: Restart tested. Operating normally."
	for _, system := range []UnitSystem{Imperial, Metric} {
		got := FormatFSMSummary(fix, asset, parts, refrigerant, system)
		if got != want {
			t.Errorf("FormatFSMSummary(%s) = %q; want %q", system, got, want)
		}
	}
}

func TestFormatFSMSummaryMinimalAndLength(t *testing.T) {
	fix := FixRecord{Symptom: "No cooling", RootCause: "Wear", Action: "Replaced part"}
	asset := Asset{ManufacturerText: "Carrier", ModelText: "48TC"}
	got := FormatFSMSummary(fix, asset, nil, nil, Imperial)
	want := "Unit: Carrier 48TC (S/N N/A)\nSymptom: No cooling\nRoot cause: Wear\nAction taken: Replaced part"
	if got != want {
		t.Fatalf("minimal summary = %q, want %q", got, want)
	}
	fix.Notes = strings.Repeat("é", 2000)
	got = FormatFSMSummary(fix, asset, nil, nil, Imperial)
	if !utf8.ValidString(got) || utf8.RuneCountInString(got) != 1500 || !strings.HasSuffix(got, "…") {
		t.Errorf("long summary contains %d runes, UTF-8 valid = %t", utf8.RuneCountInString(got), utf8.ValidString(got))
	}
}

func TestFixOutcomeTransitions(t *testing.T) {
	pending := FixOutcome{Outcome: OutcomePending}
	if got, err := pending.Label(OutcomeHeld); got != pending || !errors.Is(err, ErrInvalidTransition) {
		t.Errorf("automatic held = %+v, %v", got, err)
	}
	for _, want := range []Outcome{OutcomeCallback, OutcomeUnknown} {
		got, err := pending.Label(want)
		if err != nil || got != (FixOutcome{Outcome: want, Source: OutcomeLabeller}) {
			t.Errorf("label pending to %s = %+v, %v", want, got, err)
		}
	}
	lead, err := (FixOutcome{Outcome: OutcomeCallback, Source: OutcomeLabeller}).Override(OutcomeHeld)
	if err != nil || lead != (FixOutcome{Outcome: OutcomeHeld, Source: OutcomeLead}) {
		t.Fatalf("lead override = %+v, %v", lead, err)
	}
	if got, err := lead.Label(OutcomeCallback); got != lead || !errors.Is(err, ErrInvalidTransition) {
		t.Errorf("labeller overwrite = %+v, %v", got, err)
	}
}

func TestReviewFollowsTheActualReportValues(t *testing.T) {
	part := "Clip"
	notes := "Tested"
	report := FixInput{RootCause: "Loose panel", Action: "Secured", Notes: &notes, FaultCodes: []string{"E1"},
		PartsUsed:   []FixPart{{PartNumber: "C1", Description: &part, Quantity: 2}},
		Refrigerant: []FixRefrigerant{{Refrigerant: "R410A", RecoveredLB: 1}},
	}
	copyPart, copyNote := part, notes
	parts := []FixPart{{PartNumber: "C1", Description: &copyPart, Quantity: 2}}
	unchanged := FixPatch{RootCause: &report.RootCause, Action: &report.Action, Notes: FieldChange[string]{Present: true, Value: &copyNote},
		FaultCodes: &report.FaultCodes, PartsUsed: &parts, Refrigerant: &report.Refrigerant}
	if unchanged.ChangesEvidence(report) || (FixPatch{}).ChangesEvidence(report) {
		t.Fatal("equivalent form values withdrew approval")
	}
	newText := "Changed"
	for _, change := range []FixPatch{
		{RootCause: &newText}, {Action: &newText}, {Notes: FieldChange[string]{Present: true}},
		{FaultCodes: &[]string{}}, {PartsUsed: &[]FixPart{{PartNumber: "C1", Quantity: 2}}},
		{Refrigerant: &[]FixRefrigerant{{Refrigerant: "R410A", RecoveredLB: 2}}},
	} {
		if !change.ChangesEvidence(report) {
			t.Errorf("missed change: %+v", change)
		}
	}
}
