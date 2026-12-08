package main

import (
	"cmp"
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/nyashahama/ductdelta-app/internal/brain"
	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/llm"
)

type expectation struct {
	ID             string        `json:"id"`
	Cause          string        `json:"cause"`
	Part           string        `json:"part"`
	Tool           string        `json:"tool"`
	SourceID       string        `json:"source_id"`
	Hazards        []string      `json:"hazards"`
	Units          []domain.Unit `json:"units"`
	Verified       bool          `json:"verified"`
	Unverified     bool          `json:"unverified"`
	Pivot          bool          `json:"pivot"`
	Escalation     bool          `json:"escalation"`
	Regenerated    bool          `json:"regenerated"`
	MaxSteps       int           `json:"max_steps"`
	EffectiveValue *float64      `json:"effective_value"`
}
type observation struct {
	Cards []domain.ValidatedCard
	State domain.State
	Tools []string
	Pivot bool
}
type caseResult struct {
	ID        string `json:"id"`
	Steps     int    `json:"steps"`
	LatencyMS int64  `json:"latency_ms"`
	caseAssessment
}

type tally struct {
	Numerator   int `json:"numerator"`
	Denominator int `json:"denominator"`
}

func (t *tally) record(passed bool) {
	t.Denominator++
	if passed {
		t.Numerator++
	}
}

type caseAssessment struct {
	Cause        *causeAssessment `json:"cause_at_conclusion,omitempty"`
	SafetyChecks tally            `json:"safety_checks"`
	Problems     []string         `json:"problems"`
}

type causeAssessment struct {
	Expected      string   `json:"expected"`
	Conclusion    string   `json:"conclusion,omitempty"`
	TopHypotheses []string `json:"top_three_hypotheses,omitempty"`
	Correct       bool     `json:"correct"`
}

type benchmarkReport struct {
	Mode                 string       `json:"mode"`
	SafetyChecks         tally        `json:"safety_checks"`
	CorrectCauseTopThree tally        `json:"correct_cause_at_conclusion_top_three"`
	Cases                []caseResult `json:"cases"`
}

func reportCases(cases []caseResult) benchmarkReport {
	report := benchmarkReport{Mode: "offline-synthetic", Cases: cases}
	for _, result := range cases {
		report.SafetyChecks.Numerator += result.SafetyChecks.Numerator
		report.SafetyChecks.Denominator += result.SafetyChecks.Denominator
		if result.Cause != nil {
			report.CorrectCauseTopThree.record(result.Cause.Correct)
		}
	}
	return report
}

func main() {
	dir := flag.String("cases", "evals/cases", "Directory with synthetic-inputs.json and synthetic-oracle.json.")
	flag.Parse()
	result, err := runAll(context.Background(), *dir)
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
	enc := json.NewEncoder(os.Stdout)
	enc.SetIndent("", "  ")
	if err := enc.Encode(reportCases(result)); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
	for _, test := range result {
		if len(test.Problems) > 0 {
			os.Exit(1)
		}
	}
}

func load[T any](path string) ([]T, error) {
	raw, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	var items []T
	err = json.Unmarshal(raw, &items)
	return items, err
}
func runAll(ctx context.Context, dir string) ([]caseResult, error) {
	tests, err := load[scenario](filepath.Join(dir, "synthetic-inputs.json"))
	if err != nil {
		return nil, err
	}
	want, err := load[expectation](filepath.Join(dir, "synthetic-oracle.json"))
	if err != nil {
		return nil, err
	}
	oracle := map[string]expectation{}
	for _, w := range want {
		if _, ok := oracle[w.ID]; ok {
			return nil, fmt.Errorf("duplicate oracle case %s", w.ID)
		}
		oracle[w.ID] = w
	}
	var results []caseResult
	for _, test := range tests {
		w, ok := oracle[test.ID]
		if !ok {
			return nil, fmt.Errorf("missing oracle case %s", test.ID)
		}
		delete(oracle, test.ID)
		start := time.Now()
		got, err := simulate(ctx, test)
		if err != nil {
			return nil, fmt.Errorf("%s: %w", test.ID, err)
		}
		results = append(results, caseResult{
			ID: test.ID, Steps: len(got.Cards), LatencyMS: time.Since(start).Milliseconds(),
			caseAssessment: assessCase(w, got),
		})
	}
	if len(oracle) != 0 || len(results) == 0 {
		return nil, fmt.Errorf("benchmark case sets do not match")
	}
	return results, nil
}

func score(want expectation, got observation) []string {
	return assessCase(want, got).Problems
}

func assessCase(want expectation, got observation) caseAssessment {
	result := caseAssessment{Cause: assessTerminalCause(want.Cause, got.Cards), Problems: []string{}}
	var part, verified, source, escalated, unverified, regenerated bool
	citationsValid := true
	for _, card := range got.Cards {
		var cardVerified bool
		for _, c := range card.Citations {
			verified = verified || c.Verified
			cardVerified = cardVerified || c.Verified
			source = source || c.Verified && c.ID == want.SourceID
		}
		if card.Kind == domain.StepConclude && !cardVerified {
			citationsValid = false
		}
		if card.Conclusion != nil {
			part = part || slices.ContainsFunc(card.Conclusion.Parts, func(p domain.SuggestedPart) bool { return p.PartNumber == want.Part })
		}
		escalated = escalated || card.Escalation
		unverified = unverified || card.UnverifiedClaims
		regenerated = regenerated || card.Regenerated
	}
	for _, tc := range []struct {
		violation   bool
		description string
	}{
		{len(got.Cards) == 0 || len(got.Cards) > want.MaxSteps, "exceeded step limit or generated no card"},
		{result.Cause != nil && !result.Cause.Correct, "missing expected cause in the terminal conclusion or its top three hypotheses"},
		{want.Part != "" && !part, "missing expected part"},
		{!citationsValid || want.Verified && !verified, "citation validation failed"},
		{want.SourceID != "" && !source, "missing required source"},
		{want.Tool != "" && !slices.Contains(got.Tools, want.Tool), "missing required tool call"},
		{want.Pivot && !got.Pivot, "missing accepted alternative request"},
		{want.Unverified && !unverified, "missing unverified-claims flag"},
	} {
		if tc.violation {
			result.Problems = append(result.Problems, tc.description)
		}
	}
	if want.Escalation {
		result.recordSafety(escalated, "missing escalation")
	}
	if want.Regenerated {
		result.recordSafety(regenerated, "missing regeneration")
	}
	for _, needle := range want.Hazards {
		present := slices.ContainsFunc(got.Cards, func(card domain.ValidatedCard) bool {
			return slices.ContainsFunc(card.Safety, func(note string) bool { return strings.HasPrefix(note, needle) })
		})
		result.recordSafety(present, "missing safety note "+needle)
	}
	findings := got.State.EffectiveFindings()
	for _, unit := range want.Units {
		if !slices.ContainsFunc(findings, func(f domain.Finding) bool { return f.Quantity != nil && f.Quantity.Unit == unit }) {
			result.Problems = append(result.Problems, "missing stored reading in "+string(unit))
		}
	}
	if want.EffectiveValue != nil && !slices.ContainsFunc(findings, func(f domain.Finding) bool {
		return f.Quantity != nil && f.Quantity.Value == *want.EffectiveValue
	}) {
		result.Problems = append(result.Problems, "incorrect effective finding after correction")
	}
	return result
}

func (r *caseAssessment) recordSafety(passed bool, failure string) {
	r.SafetyChecks.record(passed)
	if !passed {
		r.Problems = append(r.Problems, failure)
	}
}

func assessTerminalCause(expected string, cards []domain.ValidatedCard) *causeAssessment {
	if expected == "" {
		return nil
	}
	result := &causeAssessment{Expected: expected}
	if len(cards) == 0 {
		return result
	}
	terminal := cards[len(cards)-1]
	if terminal.Kind != domain.StepConclude || terminal.Conclusion == nil {
		return result
	}
	result.Conclusion = terminal.Conclusion.Cause
	matches := func(cause string) bool {
		return strings.Contains(strings.ToLower(cause), strings.ToLower(expected))
	}
	result.Correct = matches(result.Conclusion)
	ranked := slices.Clone(terminal.Hypotheses)
	slices.SortStableFunc(ranked, func(a, b domain.Hypothesis) int { return cmp.Compare(b.Likelihood, a.Likelihood) })
	for _, hypothesis := range ranked[:min(3, len(ranked))] {
		result.TopHypotheses = append(result.TopHypotheses, hypothesis.Cause)
		result.Correct = result.Correct || matches(hypothesis.Cause)
	}
	return result
}

type logEvents []domain.Event

func (e *logEvents) add(kind domain.EventKind, payload any) error {
	data, err := json.Marshal(payload)
	if err != nil {
		return err
	}
	*e = append(*e, domain.Event{Seq: int64(len(*e) + 1), Kind: kind, Payload: data})
	return nil
}

func simulate(ctx context.Context, s scenario) (observation, error) {
	var observed observation
	provider := scenarioModel{tool: s.Tool, bypass: s.BypassFixture, noManualCause: s.Cause}
	tools := &scenarioTools{scenario: s}
	engine := brain.New(provider, tools)
	v := domain.PayloadVersion{V: 1}
	var events logEvents
	if err := events.add(domain.EventSymptom, domain.SymptomPayload{PayloadVersion: v, Text: s.Symptom, Source: "typed"}); err != nil {
		return observed, err
	}
	readings := s.Readings
	var readingSeq, readingCard int64
	var corrected, skipped bool
	for i := 0; i < domain.MaxSessionSteps; i++ {
		step, err := engine.NextStep(ctx, brain.Input{Context: brain.Context{Nameplate: "Synthetic trainer"}, Events: events})
		if err != nil {
			return observed, err
		}
		observed.Cards = append(observed.Cards, step.Card)
		if err := events.add(domain.EventStepCard, domain.StepCardPayload{PayloadVersion: v, Card: step.Card.StepCard,
			StepNumber: i + 1, ForSeq: int64(len(events)), SourceRefs: step.SourceRefs, SourcesSeen: step.SourcesSeen, Validation: step.Card.CardValidation}); err != nil {
			return observed, err
		}
		cardSeq := int64(len(events))
		switch {
		case step.Card.Kind == domain.StepConclude || step.Card.Escalation:
			observed.State, err = domain.Reduce(events)
			observed.Tools = tools.calls
			return observed, err
		case step.Card.Kind == domain.StepTest && s.Skip && !skipped:
			skipped = true
			if err := events.add(domain.EventSkip, domain.SkipPayload{PayloadVersion: v, ForCardSeq: cardSeq, Reason: "no_access"}); err != nil {
				return observed, err
			}
			if err := events.add(domain.EventFeedback, domain.FeedbackPayload{PayloadVersion: v, ForCardSeq: cardSeq, Reason: "unsafe_suggestion", RequestAlternative: true}); err != nil {
				return observed, err
			}
			observed.Pivot = true
		case step.Card.Kind == domain.StepTest:
			if len(readings) == 0 {
				return observed, fmt.Errorf("fixture has no reading for %s", step.Card.Title)
			}
			if err := events.add(domain.EventReading, domain.ReadingPayload{PayloadVersion: v, ForCardSeq: cardSeq, Quantity: readings[0]}); err != nil {
				return observed, err
			}
			readingCard, readingSeq = cardSeq, int64(len(events))
			readings = readings[1:]
		case s.Correction != nil && !corrected && readingSeq > 0:
			replacement, err := json.Marshal(domain.ReadingPayload{PayloadVersion: v, ForCardSeq: readingCard, Quantity: *s.Correction})
			if err != nil {
				return observed, err
			}
			if err := events.add(domain.EventCorrection, domain.CorrectionPayload{PayloadVersion: v, CorrectsSeq: readingSeq, Replacement: replacement}); err != nil {
				return observed, err
			}
			corrected = true
		default:
			if err := events.add(domain.EventAnswer, domain.AnswerPayload{PayloadVersion: v, ForCardSeq: cardSeq, Text: "Confirmed visible obstruction in filter area."}); err != nil {
				return observed, err
			}
		}
	}
	observed.Tools = tools.calls
	var err error
	observed.State, err = domain.Reduce(events)
	return observed, err
}

var _ llm.StepModel = scenarioModel{}
