package main

import (
	"context"
	"encoding/json"
	"errors"
	"math"
	"slices"
	"strings"
	"testing"

	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/llm"
	"github.com/nyashahama/ductdelta-app/internal/store"
)

func TestLiveTechnicianRejectsUnknownHiddenFactFields(t *testing.T) {
	var s scenario
	raw := []byte(`{"id":"fixture","technician_facts":[{"match":"fan","answer":"I hear a rattle.","known_cause":"oracle-only"}]}`)
	if err := json.Unmarshal(raw, &s); err == nil {
		t.Fatal("silently accepted an unexpected hidden fact field")
	}
}

type fakeFactSelector func(context.Context, string, []string) (*int, llm.TurnUsage, error)

func (f fakeFactSelector) SelectBenchFact(ctx context.Context, q string, facts []string) (*int, llm.TurnUsage, error) {
	return f(ctx, q, facts)
}

func TestLiveTechnicianUsesExactFactsAndSharedCeiling(t *testing.T) {
	const observed = "The fan starts briefly, then stops."
	ask := domain.StepCard{Kind: domain.StepAsk, Title: "Observe the unit", Instruction: "What happens after the start signal?"}
	stepCalls := 0
	diagnosis := localWireModel(func(_ context.Context, req llm.TurnRequest) (llm.TurnResult, error) {
		stepCalls++
		card := ask
		if stepCalls == 2 {
			found := slices.ContainsFunc(req.Messages, func(message llm.TurnMessage) bool {
				return strings.Contains(message.Text, observed)
			})
			if !found {
				t.Fatal("diagnostic history does not contain the selected literal observation")
			}
			card = domain.StepCard{Kind: domain.StepConclude, Title: "Report findings", Instruction: "Review the observations.",
				Conclusion: &domain.Conclusion{Cause: "Synthetic fault", Action: "Review the findings with your lead.", Confidence: .5}}
		}
		output, err := scenarioOutput(card)
		return llm.TurnResult{Output: output, Usage: llm.TurnUsage{Model: "fake-opus", InputTokens: 10, CostUSD: .000003}}, err
	})
	run := newLiveBench(t, diagnosis, 5.13)
	var s scenario
	if err := json.Unmarshal([]byte(`{"id":"fixture-tech","symptom":"The unit is intermittent","cause":"excluded hidden cause",
		"technician_facts":[{"match":"indicator color","answer":"The indicator is green."},{"answer":"The fan starts briefly, then stops."}]}`), &s); err != nil {
		t.Fatal(err)
	}
	unit := run.seed(t, s)
	selectionCalls := 0
	run.technician = fakeFactSelector(func(_ context.Context, question string, facts []string) (*int, llm.TurnUsage, error) {
		selectionCalls++
		if !strings.Contains(question, "start signal") || slices.Contains(facts, s.Cause) ||
			len(facts) != 2 || facts[1] != observed {
			t.Fatal("selector received anything other than the question and literal facts")
		}
		index := 1
		return &index, llm.TurnUsage{Model: "fake-haiku", OutputTokens: 5, CostUSD: .000004}, nil
	})
	var unused benchmarkUsage
	matched := domain.ValidatedCard{StepCard: domain.StepCard{Title: "Check the indicator color"}}
	if answer, err := run.technicianAnswer(t.Context(), unit.tenant, matched, s.TechnicianFacts, &unused); err != nil ||
		answer != "The indicator is green." || selectionCalls != 0 {
		t.Fatalf("deterministic matching used the provider: %q %v", answer, err)
	}
	got, usage, err := run.evaluate(t.Context(), s, unit, 2)
	if err != nil || len(got.Cards) != 2 || selectionCalls != 1 || usage.InputTokens != 20 ||
		usage.OutputTokens != 5 || math.Abs(usage.CostUSD-.000010) > 1e-12 || run.unresolved != 0 {
		t.Fatalf("run error=%v, cards=%d, selections=%d, usage=%+v, outstanding=%d",
			err, len(got.Cards), selectionCalls, usage, run.unresolved)
	}
	if _, err := run.reserve(t.Context(), unit.tenant, llm.StepCallMaximumUSD); err != nil {
		t.Fatal(err)
	}
	transport := errors.New("fixture interrupted")
	unknown := domain.ValidatedCard{StepCard: ask}
	run.technician = fakeFactSelector(func(context.Context, string, []string) (*int, llm.TurnUsage, error) {
		selectionCalls++
		return nil, llm.TurnUsage{}, transport
	})
	for range 3 {
		_, err := run.technicianAnswer(t.Context(), unit.tenant, unknown, s.TechnicianFacts, &usage)
		if !errors.Is(err, transport) {
			t.Fatalf("missing uncertain failure: %v", err)
		}
	}
	_, err = run.technicianAnswer(t.Context(), unit.tenant, unknown, s.TechnicianFacts, &usage)
	if !errors.Is(err, store.ErrBrainBudget) || selectionCalls != 4 || run.unresolved != 5_123_920 {
		t.Fatalf("shared ceiling failed: %v, calls=%d, outstanding=%d", err, selectionCalls, run.unresolved)
	}
}
