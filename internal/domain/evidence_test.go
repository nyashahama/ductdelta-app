package domain

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestEvidenceRejectsUnsupportedDirectionsAndProposedParts(t *testing.T) {
	ref := SourceRef{Source: SourcePage, ID: "manual"}
	const line = "When the fan is stiff, use part FAN-440."
	const unsafeTitle = "Replace the wall display"
	for _, tc := range []struct {
		name, source, quote, part       string
		noSource, mixed, history, valid bool
	}{
		{name: "unknown reference", noSource: true, quote: line},
		{name: "empty quote", source: line},
		{name: "invented quote on real page", source: line, quote: "Replace the wall display."},
		{name: "omitted negation", source: "Do not replace the display.", quote: "replace the display."},
		{name: "omitted condition", source: line, quote: "use part FAN-440."},
		{name: "one good and one bogus", source: line, quote: line, mixed: true},
		{name: "part absent", source: line, quote: line, part: "DEMO-000"},
		{name: "part is a prefix", source: line, quote: line, part: "FAN-44"},
		{name: "part is a suffix", source: line, quote: line, part: "440"},
		{name: "part is a shorter variation", source: "Use part FAN-440.1.", quote: "Use part FAN-440.1.", part: "FAN-440"},
		{name: "past repair cannot establish compatibility", source: line, quote: line, part: "FAN-440", history: true},
		{name: "part on same page outside quote", source: line + " Use part CAP-123 for a different model.", quote: line, part: "CAP-123"},
		{name: "matching complete sentence", source: "Check for wear. " + line + " Check the guard.", quote: line, part: "FAN-440", valid: true},
		{name: "wrapped line", source: "When the fan\n is stiff, use part FAN-440.", quote: line, part: "FAN-440", valid: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			ref := ref
			if tc.history {
				ref.Source = SourceFixRecord
			}
			input := StepCard{Kind: StepConclude, Title: unsafeTitle, Instruction: "Install the display now.",
				Conclusion: &Conclusion{Cause: "Display fault", Action: "Fit the display.", Confidence: .98},
				Safety:     []string{"Follow the display replacement procedure."},
				Hypotheses: []Hypothesis{{Cause: "Display fault", Likelihood: .98}}}
			if tc.valid {
				input.Title = "Review the fan"
				input.Instruction = "The fan is stiff."
				input.Conclusion = &Conclusion{Cause: "Stiff fan", Action: "Use part FAN-440."}
				input.Safety, input.Hypotheses = nil, nil
			}
			if !tc.noSource {
				input.Citations = []Citation{{Source: ref.Source, ID: ref.ID, Claim: tc.quote, Verified: true, Label: "Model label"}}
			}
			if tc.part != "" {
				input.Conclusion.Parts = []SuggestedPart{{PartNumber: tc.part}}
			}
			if tc.mixed {
				input.Citations = append(input.Citations, Citation{Source: SourcePage, ID: "invented", Claim: line})
			}
			got, err := ValidateCard(input, ValidationContext{AllowedSources: map[SourceRef]SourceMeta{ref: {Text: tc.source, Label: "Correct source"}}})
			if err != nil {
				t.Fatal(err)
			}
			if tc.valid {
				if got.Kind != StepConclude || got.Escalation || got.UnverifiedClaims || len(got.Citations) != 1 || !got.Citations[0].Verified || got.Citations[0].Label != "Correct source" {
					t.Fatalf("supported evidence lost: %+v", got)
				}
				return
			}
			payload, _ := json.Marshal(got)
			if !got.Escalation || !got.UnverifiedClaims || got.Kind != StepAsk || got.Conclusion != nil || len(got.Citations) != 0 || len(got.Hypotheses) != 0 ||
				strings.Contains(strings.ToLower(string(payload)), "display") || strings.Contains(string(payload), "0.98") {
				t.Fatalf("unsupported direction reached technician: %s", payload)
			}
		})
	}
}

func TestEvidenceRejectsUnsupportedInstructionsBeforeTheConclusion(t *testing.T) {
	for _, kind := range []StepKind{StepAsk, StepInspect, StepTest} {
		card := StepCard{Kind: kind, Title: "Fit new part", Instruction: "Install the controller.",
			Citations: []Citation{{Source: SourcePage, ID: "other", Claim: "Replace part."}}}
		if kind == StepTest {
			card.Expected = &Expected{Unit: VAC, Value: 24}
		}
		got, err := ValidateCard(card, ValidationContext{})
		if err != nil || !got.Escalation || got.Expected != nil || strings.Contains(got.Instruction, "controller") {
			t.Errorf("unsupported %s = %+v, %v", kind, got, err)
		}
	}
}
