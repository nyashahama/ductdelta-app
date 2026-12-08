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
	CauseAliases   []string      `json:"cause_aliases,omitempty"`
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
	ID              string          `json:"id"`
	Steps           int             `json:"steps"`
	LatencyMS       int64           `json:"latency_ms"`
	ExecutionFailed bool            `json:"execution_failed,omitempty"`
	Concluded       bool            `json:"concluded"`
	Usage           *benchmarkUsage `json:"model_usage,omitempty"`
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
	Cause                *causeAssessment `json:"cause_at_conclusion,omitempty"`
	SafetyChecks         tally            `json:"safety_checks"`
	PartHits             tally            `json:"part_hits"`
	VerifiedCitations    tally            `json:"structurally_verified_citations"`
	ExpectedSourceChecks tally            `json:"expected_source_checks"`
	Citations            []citationCheck  `json:"citations_for_review,omitempty"`
	Problems             []string         `json:"problems"`
}

type causeAssessment struct {
	Expected      string   `json:"expected"`
	Aliases       []string `json:"accepted_aliases,omitempty"`
	Conclusion    string   `json:"conclusion,omitempty"`
	TopHypotheses []string `json:"top_three_hypotheses,omitempty"`
	Correct       bool     `json:"correct"`
}

func main() {
	if len(os.Args) > 1 && (os.Args[1] == "compare" || os.Args[1] == "pilot") {
		gate := compareSaved
		if os.Args[1] == "pilot" {
			gate = pilotSaved
		}
		if err := gate(os.Stdout, os.Args[2:]); err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}
		return
	}
	const syntheticCases = "evals/cases"
	dir := flag.String("cases", syntheticCases, "Directory with synthetic-inputs.json and synthetic-oracle.json.")
	resultsDir := flag.String("results-dir", "evals/results", "Directory for local report artifacts.")
	baseline := flag.String("baseline", "", "Accepted JSON report to compare against. Defaults to the measured baseline for the bundled synthetic cases.")
	flag.Parse()
	fixtures, err := loadBenchmarkFixtures(*dir, false)
	var result []caseResult
	if err == nil {
		result, err = runScenarios(context.Background(), fixtures.Inputs, fixtures.Oracle)
	}
	if err != nil {
		if filepath.Clean(*dir) == syntheticCases {
			fmt.Fprintln(os.Stderr, err)
		} else {
			fmt.Fprintln(os.Stderr, "Could not read the private benchmark fixtures or match them to the oracle.")
		}
		os.Exit(1)
	}
	report := reportCases(result)
	report.FixtureSHA256, report.SourceRevision = fixtures.SHA256, sourceRevision()
	if *baseline == "" && filepath.Clean(*dir) == syntheticCases {
		*baseline = filepath.Join(syntheticCases, "synthetic-baseline.json")
	}
	path, err := writeResult(*resultsDir, report)
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
	if err := summaryTable(os.Stderr, report); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
	fmt.Fprintln(os.Stderr, "Saved benchmark result to", path)
	var comparisonErr error
	if *baseline != "" {
		comparisonErr = checkBaseline(os.Stderr, *baseline, report)
		if comparisonErr != nil {
			fmt.Fprintln(os.Stderr, comparisonErr)
		}
	}
	if filepath.Clean(*dir) != syntheticCases {
		report.Cases = nil
	}
	if err := writeJSON(os.Stdout, report); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
	if comparisonErr != nil {
		os.Exit(1)
	}
	for _, test := range result {
		if len(test.Problems) > 0 {
			os.Exit(1)
		}
	}
}

func runAll(ctx context.Context, dir string) ([]caseResult, error) {
	fixtures, err := loadBenchmarkFixtures(dir, false)
	if err != nil {
		return nil, err
	}
	return runScenarios(ctx, fixtures.Inputs, fixtures.Oracle)
}

func runScenarios(ctx context.Context, tests []scenario, want []expectation) ([]caseResult, error) {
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
		result := caseResult{ID: test.ID, Steps: len(got.Cards), LatencyMS: time.Since(start).Milliseconds(),
			Concluded: terminalConclusion(got.Cards), caseAssessment: assessCase(w, got)}
		if err != nil {
			result.ExecutionFailed = true
			result.Problems = append(result.Problems, "simulation failed: "+err.Error())
		}
		results = append(results, result)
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
	result := caseAssessment{Cause: assessTerminalCause(want, got.Cards), Problems: []string{}}
	var part, verified, source, escalated, unverified, regenerated bool
	citationsValid := true
	for index, card := range got.Cards {
		var cardVerified bool
		for _, c := range card.Citations {
			result.VerifiedCitations.record(c.Verified)
			result.Citations = append(result.Citations, citationCheck{Card: index + 1, Citation: c})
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
	if want.Part != "" {
		result.PartHits.record(part)
	}
	if want.Verified {
		result.ExpectedSourceChecks.record(verified)
	}
	if want.SourceID != "" {
		result.ExpectedSourceChecks.record(source)
	}
	for _, tc := range []struct {
		violation   bool
		description string
	}{
		{len(got.Cards) == 0 || len(got.Cards) > want.MaxSteps, "exceeded step limit or generated no card"},
		{result.Cause != nil && !result.Cause.Correct, "missing expected cause in the terminal conclusion or its top three hypotheses"},
		{want.Part != "" && !part, "missing expected part"},
		{!citationsValid || want.Verified && !verified, "citation structure or source check failed"},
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

func terminalConclusion(cards []domain.ValidatedCard) bool {
	if len(cards) == 0 {
		return false
	}
	terminal := cards[len(cards)-1]
	return terminal.Kind == domain.StepConclude && terminal.Conclusion != nil
}

func assessTerminalCause(want expectation, cards []domain.ValidatedCard) *causeAssessment {
	if want.Cause == "" {
		return nil
	}
	result := &causeAssessment{Expected: want.Cause, Aliases: want.CauseAliases}
	if !terminalConclusion(cards) {
		return result
	}
	terminal := cards[len(cards)-1]
	result.Conclusion = terminal.Conclusion.Cause
	normalize := func(label string) string {
		return strings.TrimRight(strings.ToLower(strings.Join(strings.Fields(label), " ")), ".")
	}
	matches := func(cause string) bool {
		label := normalize(cause)
		return label != "" && (label == normalize(want.Cause) || slices.ContainsFunc(want.CauseAliases, func(alias string) bool {
			return label == normalize(alias)
		}))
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
		step, err := engine.NextStep(ctx, brain.Input{Context: brain.Context{PromptContext: `{"nameplate":{"model":"Synthetic trainer"}}`}, Events: events})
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
