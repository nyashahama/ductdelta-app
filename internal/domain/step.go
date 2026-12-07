package domain

import (
	"errors"
	"fmt"
	"strings"
	"unicode/utf8"
)

// StepKind describes the expected technician interaction.
type StepKind string

const (
	StepTest     StepKind = "test"
	StepInspect  StepKind = "inspect"
	StepAsk      StepKind = "ask"
	StepConclude StepKind = "conclude"
)

type CitationSource string

const (
	SourcePage      CitationSource = "page"
	SourceFixRecord CitationSource = "fix_record"
)

// SourceRef is the pair supplied by the model. It is only trusted after lookup
// in the current session's authorized source map.
type SourceRef struct {
	Source CitationSource `json:"source"`
	ID     string         `json:"id"`
}

type SourceMeta struct {
	Label    string
	Warnings []string
	Text     string
}

type Citation struct {
	Source   CitationSource `json:"source"`
	ID       string         `json:"id"`
	Claim    string         `json:"claim"`
	Verified bool           `json:"verified"`
	Label    string         `json:"label"`
}

type Hypothesis struct {
	Cause      string  `json:"cause"`
	Likelihood float64 `json:"likelihood"`
}

type SuggestedPart struct {
	PartNumber  string `json:"part_number"`
	Description string `json:"description"`
}

type Conclusion struct {
	Cause      string          `json:"cause"`
	Confidence float64         `json:"confidence"`
	Action     string          `json:"action"`
	Parts      []SuggestedPart `json:"parts,omitempty"`
}

type StepCard struct {
	Kind        StepKind     `json:"kind"`
	Title       string       `json:"title"`
	Instruction string       `json:"instruction"`
	Expected    *Expected    `json:"expected,omitempty"`
	Choices     []string     `json:"choices,omitempty"`
	Safety      []string     `json:"safety"`
	Citations   []Citation   `json:"citations"`
	Hypotheses  []Hypothesis `json:"hypotheses"`
	Conclusion  *Conclusion  `json:"conclusion,omitempty"`
}

type ValidationContext struct {
	StepNumber     int
	AllowedSources map[SourceRef]SourceMeta
}

type CardValidation struct {
	UnverifiedClaims    bool `json:"unverified_claims"`
	SafetyAddedByServer bool `json:"safety_added_by_server"`
	Escalation          bool `json:"escalation"`
	Regenerated         bool `json:"regenerated"`
}

type ValidatedCard struct {
	StepCard
	CardValidation
}

const MaxSessionSteps = 40

// ValidateCard applies the ordered model-output validation pipeline.
func ValidateCard(card StepCard, ctx ValidationContext) (ValidatedCard, error) {
	if ctx.StepNumber > MaxSessionSteps {
		return EscalationCard(nil), nil
	}
	if err := validateCardStructure(card); err != nil {
		return ValidatedCard{}, err
	}

	card.Citations = append([]Citation{}, card.Citations...)
	card.Hypotheses = append([]Hypothesis{}, card.Hypotheses...)
	result := ValidatedCard{StepCard: card}
	result.UnverifiedClaims = len(card.Citations) == 0 && card.Kind != StepAsk
	var pageWarnings []string
	var verifiedPages []SourceMeta
	verified := 0
	for i := range result.Citations {
		citation := &result.Citations[i]
		meta, ok := ctx.AllowedSources[SourceRef{Source: citation.Source, ID: citation.ID}]
		citation.Verified = ok
		if !ok {
			citation.Label = "Unverified source"
			result.UnverifiedClaims = true
			continue
		}
		citation.Label = meta.Label
		verified++
		if citation.Source == SourcePage {
			pageWarnings = append(pageWarnings, meta.Warnings...)
			verifiedPages = append(verifiedPages, meta)
		}
	}

	// Keep the proposed action available for safety checks even if the conclusion is downgraded.
	text := card.Title + "\n" + card.Instruction
	if card.Conclusion != nil {
		text += "\n" + card.Conclusion.Action
	}
	if card.Kind == StepConclude && verified == 0 {
		result.Kind = StepAsk
		result.Conclusion = nil
		result.Choices = []string{"Escalate to lead", "Enter my own conclusion", "Continue troubleshooting"}
		result.Instruction = "Unverified conclusion — no manual page or prior fix supports this finding. Consider escalating before replacing parts.\n\n" + card.Instruction
		result.Escalation = true
		result.UnverifiedClaims = true
	}

	var unit Unit
	if result.Expected != nil {
		unit = result.Expected.Unit
	}
	result.Safety, result.SafetyAddedByServer = applySafety(result.Safety, pageWarnings, text, unit)
	if prohibitedBypass(text, verifiedPages) {
		return ValidatedCard{}, ErrProhibitedBypass
	}
	return result, nil
}

func validateCardStructure(card StepCard) error {
	if !nonBlankAtMost(card.Title, 120) || !nonBlankAtMost(card.Instruction, 1500) {
		return fmt.Errorf("%w: title or instruction length", ErrInvalidCard)
	}
	switch card.Kind {
	case StepTest:
		if card.Expected == nil || card.Expected.Unit.Dimension() == "" || !finite(card.Expected.Value) ||
			card.Conclusion != nil || len(card.Choices) != 0 {
			return fmt.Errorf("%w: test requires an expected reading", ErrInvalidCard)
		}
		if tolerance := card.Expected.Tolerance; tolerance != nil && (!finite(*tolerance) || *tolerance < 0) {
			return fmt.Errorf("%w: invalid tolerance", ErrInvalidCard)
		}
	case StepInspect, StepAsk:
		if card.Expected != nil || card.Conclusion != nil || len(card.Choices) > 6 ||
			card.Kind == StepAsk && len(card.Choices) == 1 {
			return fmt.Errorf("%w: invalid inspection or question fields", ErrInvalidCard)
		}
		choices := make(map[string]bool, len(card.Choices))
		for _, choice := range card.Choices {
			if !nonBlankAtMost(choice, 200) || choices[choice] {
				return fmt.Errorf("%w: choices must be non-empty and unique", ErrInvalidCard)
			}
			choices[choice] = true
		}
	case StepConclude:
		if card.Conclusion == nil || card.Expected != nil || len(card.Choices) != 0 {
			return fmt.Errorf("%w: conclusion fields are inconsistent", ErrInvalidCard)
		}
	default:
		return fmt.Errorf("%w: unknown step kind", ErrInvalidCard)
	}
	return nil
}

func nonBlankAtMost(value string, limit int) bool {
	return strings.TrimSpace(value) != "" && utf8.ValidString(value) && utf8.RuneCountInString(value) <= limit
}

// EscalationCard supplies the safe fallback for the step cap or failed regeneration.
func EscalationCard(cause error) ValidatedCard {
	card := StepCard{
		Kind:        StepAsk,
		Title:       "Escalate to lead technician",
		Instruction: "This diagnosis has reached 40 steps without a confirmed cause. Stop and call your lead technician to review the readings.",
		Choices:     []string{"Escalating to lead", "Closing without assistant"},
		Safety:      []string{},
		Citations:   []Citation{},
		Hypotheses:  []Hypothesis{},
	}
	switch {
	case errors.Is(cause, ErrProhibitedBypass):
		card.Title = "Escalate — safety control check"
		card.Instruction = "Do not bypass or jumper a safety control without an explicit OEM manual test procedure. Inspect the circuit with power off or escalate to your lead technician."
		card.Choices = []string{"Escalate to lead", "Inspect switch continuity (power off)"}
		card.Safety = []string{"Safety interlock warning: never leave or run equipment with a safety control bypassed."}
	case cause != nil:
		card.Instruction = "DuctDelta could not produce a valid diagnostic step. Call your lead technician to review the readings."
	}
	return ValidatedCard{StepCard: card, CardValidation: CardValidation{Escalation: true}}
}
