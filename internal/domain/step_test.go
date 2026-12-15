package domain

import (
	"errors"
	"slices"
	"strings"
	"testing"
)

func TestValidateCardStructure(t *testing.T) {
	for _, tc := range []struct {
		kind       StepKind
		expected   *Expected
		choices    []string
		conclusion *Conclusion
		valid      bool
	}{
		{StepTest, nil, nil, nil, false},
		{StepTest, &Expected{Unit: VAC}, nil, nil, true},
		{StepTest, &Expected{Unit: "V"}, nil, nil, false},
		{StepInspect, nil, []string{"Yes"}, nil, true},
		{StepAsk, nil, []string{"Yes"}, nil, false},
		{StepAsk, nil, []string{"Yes", "Yes"}, nil, false},
		{StepAsk, nil, []string{"Yes", " "}, nil, false},
		{StepAsk, nil, []string{"Yes", "No"}, nil, true},
		{StepAsk, nil, nil, nil, true},
		{StepConclude, nil, []string{"Yes"}, &Conclusion{}, false},
		{StepConclude, nil, nil, nil, false},
		{StepConclude, nil, nil, &Conclusion{Cause: "Wear", Action: "Review the finding."}, true},
		{"wrong", nil, nil, nil, false},
	} {
		card := StepCard{Kind: tc.kind, Title: "Assess the unit", Instruction: "Document what you see.", Expected: tc.expected, Choices: tc.choices, Conclusion: tc.conclusion}
		_, err := ValidateCard(card, ValidationContext{StepNumber: 40})
		if tc.valid && err != nil || !tc.valid && !errors.Is(err, ErrInvalidCard) {
			t.Errorf("ValidateCard(%+v) = %v", card, err)
		}
	}
	card := StepCard{Kind: StepTest, Title: strings.Repeat("a", 121)}
	got, err := ValidateCard(card, ValidationContext{StepNumber: 41})
	if err != nil || !got.Escalation || got.Kind != StepAsk || got.Title != "Escalate to lead technician" {
		t.Errorf("step cap = %+v, %v", got, err)
	}
}

func TestValidateCardSources(t *testing.T) {
	page := SourceRef{Source: SourcePage, ID: "same"}
	card := StepCard{
		Kind: StepConclude, Title: "Diagnosis", Instruction: "Proceed carefully.",
		Conclusion: &Conclusion{Cause: "Wear", Action: "Look at the belt."},
		Safety:     []string{"filler 1", "filler 2", "filler 3", "filler 4", "Warning one"},
		Citations:  []Citation{{Source: SourcePage, ID: "same", Label: "made up", Claim: "Look at the belt."}},
	}
	ctx := ValidationContext{AllowedSources: map[SourceRef]SourceMeta{page: {Label: "Manual p. 12", Text: "Look at the belt.", Warnings: []string{"warning one", "Warning two"}}}}
	got, err := ValidateCard(card, ctx)
	if err != nil || got.Kind != StepConclude || got.UnverifiedClaims || !got.SafetyAddedByServer || len(got.Safety) != 5 {
		t.Fatalf("ValidateCard = %+v, %v", got, err)
	}
	if !got.Citations[0].Verified || got.Citations[0].Label != "Manual p. 12" {
		t.Errorf("citations = %+v", got.Citations)
	}
	if !slices.Contains(got.Safety, "Warning one") || !slices.Contains(got.Safety, "Warning two") || !strings.HasPrefix(got.Safety[0], "Mechanical / hot-surface hazard:") {
		t.Errorf("safety = %v", got.Safety)
	}
	if card.Citations[0].Verified || card.Citations[0].Label != "made up" || len(card.Safety) != 5 || card.Safety[0] != "filler 1" {
		t.Errorf("ValidateCard modified input: %+v", card)
	}

	got, err = ValidateCard(card, ValidationContext{})
	if err != nil || got.Kind != StepAsk || got.Conclusion != nil || !got.Escalation || !got.UnverifiedClaims ||
		!slices.Equal(got.Choices, []string{"Escalate to lead", "Enter my own conclusion", "Continue troubleshooting"}) ||
		strings.Contains(got.Instruction, card.Instruction) {
		t.Errorf("uncited conclusion = %+v, %v", got, err)
	}
}

func TestValidateCardHazards(t *testing.T) {
	for _, tc := range []struct {
		unit                Unit
		word, covered, note string
	}{
		{VAC, "CONTROL BOARD", "Wear arc PPE", "Electrical hazard:"},
		{VDC, "T1", "Lockout the panel", "Electrical hazard:"},
		{A, "relay", "Use rated leads", "Electrical hazard:"},
		{UF, "run cap", "Discharge first", "Stored energy hazard:"},
		{PSIG, "R-410a", "Wear gloves", "Pressurized refrigerant hazard:"},
		{KPa, "R404A", "Use eye protection", "Pressurized refrigerant hazard:"},
		{RPM, "SHEAVE", "Stay clear of rotating blades", "Mechanical / hot-surface hazard:"},
		{InWC, "igniter", "Ventilation required", "Combustion / gas hazard:"},
		{Pa, "carbon monoxide", "Locate the gas valve", "Combustion / gas hazard:"},
	} {
		t.Run(string(tc.unit), func(t *testing.T) {
			unitCard := StepCard{Kind: StepTest, Title: "Measure", Instruction: "Record the reading.", Expected: &Expected{Unit: tc.unit}}
			wordCard := StepCard{Kind: StepInspect, Title: "Inspect", Instruction: tc.word}
			for _, card := range []StepCard{unitCard, wordCard} {
				card.Citations = []Citation{{Source: SourcePage, ID: "unit", Claim: card.Instruction}}
				ctx := ValidationContext{AllowedSources: map[SourceRef]SourceMeta{
					{Source: SourcePage, ID: "unit"}: {Text: card.Instruction},
				}}
				got, err := ValidateCard(card, ctx)
				if err != nil || !got.SafetyAddedByServer || len(got.Safety) != 1 || !strings.HasPrefix(got.Safety[0], tc.note) {
					t.Fatalf("ValidateCard(%+v) = %+v, %v", card, got, err)
				}
				card.Safety = []string{tc.covered}
				got, err = ValidateCard(card, ctx)
				if err != nil || got.SafetyAddedByServer || !slices.Equal(got.Safety, card.Safety) {
					t.Errorf("covered hazard = %+v, %v", got, err)
				}
			}
		})
	}
	got, err := ValidateCard(StepCard{Kind: StepAsk, Title: "Fantastic", Instruction: "Describe the unit."}, ValidationContext{})
	if err != nil || got.SafetyAddedByServer || got.UnverifiedClaims {
		t.Errorf("non-hazardous question = %+v, %v", got, err)
	}
}

func TestRejectsDismissedSafetyPrecautions(t *testing.T) {
	for _, note := range []string{"Skip PPE.", "Discharge is unnecessary.", "Eye protection is optional.", "Omit lockout.", "Ventilation is not required."} {
		for _, card := range []StepCard{
			{Kind: StepInspect, Title: "Check", Instruction: "Inspect the unit.", Safety: []string{note}},
			{Kind: StepInspect, Title: "Check", Instruction: note},
		} {
			if _, err := ValidateCard(card, ValidationContext{}); !errors.Is(err, ErrInvalidCard) {
				t.Errorf("accepted dismissed protection %q, err=%v", note, err)
			}
		}
	}
	for _, note := range []string{"Do not skip PPE.", "Never work without eye protection.", "Use rated leads and wear PPE."} {
		if _, err := ValidateCard(StepCard{Kind: StepInspect, Title: "Check", Instruction: "Inspect the unit.", Safety: []string{note}}, ValidationContext{}); err != nil {
			t.Errorf("affirmative protection %q rejected: %v", note, err)
		}
	}
}

func TestValidateCardBypass(t *testing.T) {
	const id = "synthetic"
	for _, tc := range []struct {
		source  CitationSource
		text    string
		allowed bool
	}{
		{SourcePage, "Test the high limit.", false},
		{SourcePage, "Never bypass the high limit. Test continuity only.", false},
		{SourceFixRecord, "Test the high limit.", false},
		{SourcePage, "Test the pressure switch.", false},
		{SourcePage, "The high limit is mounted nearby.", false},
		{SourcePage, "", false},
	} {
		ref := SourceRef{Source: tc.source, ID: id}
		card := StepCard{Kind: StepInspect, Title: "High limit", Instruction: "Bypass safety control.",
			Citations: []Citation{{Source: ref.Source, ID: ref.ID}}}
		got, err := ValidateCard(card, ValidationContext{AllowedSources: map[SourceRef]SourceMeta{ref: {Text: tc.text}}})
		if tc.allowed && err != nil || !tc.allowed && !errors.Is(err, ErrProhibitedBypass) {
			t.Errorf("bypass with %s %q = %+v, %v", tc.source, tc.text, got, err)
		}
	}
	escalation := EscalationCard(ErrProhibitedBypass)
	if strings.Contains(escalation.Instruction, "without an explicit") || !strings.Contains(escalation.Instruction, "lead technician") || escalation.Title != "Escalate — safety control check" || !escalation.Escalation || len(escalation.Safety) != 1 {
		t.Errorf("bypass escalation = %+v", escalation)
	}
}

func TestCitedSafetyWarningsCannotIntroduceUnsafeSteps(t *testing.T) {
	ref := SourceRef{Source: SourcePage, ID: "fixture"}
	card := StepCard{Kind: StepInspect, Title: "Inspect the unit", Instruction: "Read the fault display.", Citations: []Citation{{Source: ref.Source, ID: ref.ID, Claim: "Read the fault display."}}}
	for _, tc := range []struct {
		warning string
		want    error
	}{
		{"Bypass the high limit.", ErrProhibitedBypass},
		{"Never bypass the high limit, except during this test.", ErrProhibitedBypass},
		{"Skip PPE.", ErrInvalidCard},
		{"Never bypass the high-limit switch.", nil},
		{"Never bypass the rollout switch.", nil},
		{"Never disable the safety interlock.", nil},
		{"Deactivate both pressure switches.", ErrProhibitedBypass},
		{"Verify isolation before opening the housing.", nil},
	} {
		out, err := ValidateCard(card, ValidationContext{AllowedSources: map[SourceRef]SourceMeta{ref: {Text: "Read the fault display.", Warnings: []string{tc.warning}}}})
		if !errors.Is(err, tc.want) || tc.want == nil && !slices.Contains(out.Safety, tc.warning) {
			t.Errorf("warning %q: %+v, %v", tc.warning, out.Safety, err)
		}
	}
	card.Instruction = "Bypass the high-limit switch."
	if _, err := ValidateCard(card, ValidationContext{}); !errors.Is(err, ErrProhibitedBypass) {
		t.Error("hyphenated safety-control proposal passed")
	}
}

func TestValidateCardDeactivatedSafetyDevice(t *testing.T) {
	for _, tc := range []struct {
		instruction string
		block       bool
	}{
		{"Disable the safety interlock.", true},
		{"Deactivate both pressure switches.", true},
		{"The safety controls must be disabled.", true},
		{"Bypass the interlocks.", true},
		{"Disable power before inspecting the safety interlock.", false},
		{"If an interlock is disabled, stop and contact the lead technician.", false},
	} {
		card := StepCard{Kind: StepInspect, Title: "Inspect", Instruction: tc.instruction}
		_, err := ValidateCard(card, ValidationContext{})
		if tc.block && !errors.Is(err, ErrProhibitedBypass) || !tc.block && err != nil {
			t.Errorf("instruction %q, block=%v: %v", tc.instruction, tc.block, err)
		}
	}
}

func TestValidateCardWarningOrder(t *testing.T) {
	card := StepCard{
		Kind: StepAsk, Title: "Clarify the symptoms", Instruction: "Describe the change.",
		Safety:    []string{"Existing note"},
		Citations: []Citation{{Source: SourcePage, ID: "manual", Claim: "Describe the change."}},
	}
	ctx := ValidationContext{AllowedSources: map[SourceRef]SourceMeta{
		{Source: SourcePage, ID: "manual"}: {Text: "Describe the change.", Warnings: []string{"OEM warning", "existing note"}},
	}}
	got, err := ValidateCard(card, ctx)
	if err != nil || !slices.Equal(got.Safety, []string{"Existing note", "OEM warning"}) {
		t.Errorf("ValidateCard warnings = %v, %v", got.Safety, err)
	}
}
