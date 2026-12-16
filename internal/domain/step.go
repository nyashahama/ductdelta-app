package domain

import (
	"errors"
	"fmt"
	"regexp"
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
	TechnicianStopped   bool `json:"technician_stopped,omitempty"`
	EvidenceReviewed    bool `json:"evidence_reviewed,omitempty"`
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
	for i := range result.Citations {
		citation := &result.Citations[i]
		meta, ok := ctx.AllowedSources[SourceRef{Source: citation.Source, ID: citation.ID}]
		if ok && citation.Source == SourcePage {
			pageWarnings = append(pageWarnings, meta.Warnings...)
		}
		citation.Verified = ok && quotePresent(meta.Text, citation.Claim)
		if !citation.Verified {
			result.UnverifiedClaims = true
			continue
		}
		citation.Label = meta.Label
	}

	// Check the original card and warnings even when the finding will be hidden.
	text := card.technicianText()
	var unit Unit
	if result.Expected != nil {
		unit = result.Expected.Unit
	}
	modelText := text + "\n" + strings.Join(card.Safety, "\n")
	if err := validateSafetyDirections(modelText, pageWarnings); err != nil {
		return ValidatedCard{}, err
	}
	for _, choice := range card.Choices {
		if contactChoice.MatchString(choice) {
			return ValidatedCard{}, fmt.Errorf("%w: choices must describe observations", ErrInvalidCard)
		}
	}
	if result.UnverifiedClaims || !partsSupported(result.StepCard) {
		blocked := InsufficientEvidence()
		blocked.Safety, blocked.SafetyAddedByServer = applySafety(nil, nil, text, unit)
		return blocked, nil
	}
	result.Safety, result.SafetyAddedByServer = applySafety(result.Safety, pageWarnings, text, unit)
	return result, nil
}

// A choice records an observation. Only the separate help workflow contacts
// another person. Reject common contact controls even on otherwise valid asks.
var contactChoice = regexp.MustCompile(`(?i)\b(?:escalat(?:e|ing|ion)|(?:call|contact|ask|message|notify|request|send|page|get)\b.{0,48}\b(?:lead|help|supervisor|senior|support|manager|assistance))\b`)

func validateCardStructure(card StepCard) error {
	if !nonBlankAtMost(card.Title, 120) || !nonBlankAtMost(card.Instruction, 1500) {
		return fmt.Errorf("%w: title or instruction length", ErrInvalidCard)
	}
	if err := validateCardDetails(card); err != nil {
		return err
	}
	switch card.Kind {
	case StepTest:
		if card.Expected == nil || ValidateReading(Quantity{Value: card.Expected.Value, Unit: card.Expected.Unit}, true) != nil ||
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

func (card StepCard) technicianText() string {
	lines := []string{card.Title, card.Instruction}
	lines = append(lines, card.Choices...)
	for _, c := range card.Citations {
		lines = append(lines, c.Claim)
	}
	for _, h := range card.Hypotheses {
		lines = append(lines, h.Cause)
	}
	if c := card.Conclusion; c != nil {
		lines = append(lines, c.Cause, c.Action)
		for _, p := range c.Parts {
			lines = append(lines, p.PartNumber, p.Description)
		}
	}
	return strings.Join(lines, "\n")
}

func validateCardDetails(card StepCard) error {
	if len(card.Safety) > maxSafetyNotes || len(card.Citations) > 8 || len(card.Hypotheses) > 5 {
		return fmt.Errorf("%w: too many safety notes, citations or hypotheses", ErrInvalidCard)
	}
	for _, note := range card.Safety {
		if !nonBlankAtMost(note, 400) {
			return fmt.Errorf("%w: invalid safety note", ErrInvalidCard)
		}
	}
	for _, c := range card.Citations {
		if (c.Source != SourcePage && c.Source != SourceFixRecord) || !nonBlankAtMost(c.ID, 100) || utf8.RuneCountInString(c.Claim) > 300 {
			return fmt.Errorf("%w: invalid citation", ErrInvalidCard)
		}
	}
	for _, h := range card.Hypotheses {
		if !nonBlankAtMost(h.Cause, 200) || !probability(h.Likelihood) {
			return fmt.Errorf("%w: invalid hypothesis", ErrInvalidCard)
		}
	}
	if c := card.Conclusion; c != nil {
		if !nonBlankAtMost(c.Cause, 500) || !nonBlankAtMost(c.Action, 2000) || !probability(c.Confidence) || len(c.Parts) > 10 {
			return fmt.Errorf("%w: invalid conclusion", ErrInvalidCard)
		}
		for _, p := range c.Parts {
			if !nonBlankAtMost(p.PartNumber, 60) || utf8.RuneCountInString(p.Description) > 200 {
				return fmt.Errorf("%w: invalid suggested part", ErrInvalidCard)
			}
		}
	}
	return nil
}

func probability(p float64) bool { return finite(p) && p >= 0 && p <= 1 }

func nonBlankAtMost(value string, limit int) bool {
	return strings.TrimSpace(value) != "" && utf8.ValidString(value) && utf8.RuneCountInString(value) <= limit
}

// EscalationCard supplies the safe fallback for the step cap or failed regeneration.
func EscalationCard(cause error) ValidatedCard {
	card := StepCard{
		Kind:        StepAsk,
		Title:       "Escalate to lead technician",
		Instruction: "This diagnosis has reached 40 steps without a confirmed cause. Stop and call your lead technician to review the readings.",
		Safety:      []string{},
		Citations:   []Citation{},
		Hypotheses:  []Hypothesis{},
	}
	switch {
	case errors.Is(cause, ErrProhibitedBypass):
		card.Title = "Escalate — safety control check"
		card.Instruction = "Leave the safety control in service. Stop this step and contact your lead technician."
		card.Safety = []string{"Safety interlock warning: never leave or run equipment with a safety control bypassed."}
	case cause != nil:
		card.Instruction = "DuctDelta could not produce a valid diagnostic step. Call your lead technician to review the readings."
	}
	return ValidatedCard{StepCard: card, CardValidation: CardValidation{Escalation: true}}
}
