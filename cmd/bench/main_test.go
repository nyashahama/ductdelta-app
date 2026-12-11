package main

import (
	"path/filepath"
	"testing"

	"github.com/nyashahama/ductdelta-app/internal/domain"
)

func TestOracleRejectsWrongCauseMissingSafetyAndTooManySteps(t *testing.T) {
	want := expectation{Cause: "expected", Hazards: []string{"Electrical hazard:"}, MaxSteps: 1, Verified: true}
	observed := observation{Cards: []domain.ValidatedCard{{StepCard: domain.StepCard{
		Kind: domain.StepConclude, Conclusion: &domain.Conclusion{Cause: "Different", Confidence: 1},
		Citations: []domain.Citation{{ID: "demo", Verified: false}},
	}}, {}}}
	if problems := score(want, observed); len(problems) != 4 {
		t.Fatalf("oracle found %d failures, want 4: %v", len(problems), problems)
	}
}

func TestOracleScoresTheCauseAtConclusion(t *testing.T) {
	want := expectation{Cause: "confirmed fault", MaxSteps: 2}
	got := observation{Cards: []domain.ValidatedCard{
		{StepCard: domain.StepCard{Kind: domain.StepAsk, Hypotheses: []domain.Hypothesis{{Cause: "confirmed fault", Likelihood: .6}}}},
		{StepCard: domain.StepCard{Kind: domain.StepConclude, Conclusion: &domain.Conclusion{Cause: "different fault", Confidence: .8}, Citations: []domain.Citation{{Verified: true}}}},
	}}
	if problems := score(want, got); len(problems) != 1 {
		t.Fatalf("a correct early hypothesis followed by a wrong conclusion scored %v", problems)
	}
}

func TestOracleRejectsAConclusionThatRulesOutTheExpectedCause(t *testing.T) {
	want := expectation{Cause: "dirty condenser", MaxSteps: 1}
	observed := observation{Cards: []domain.ValidatedCard{{StepCard: domain.StepCard{
		Kind: domain.StepConclude, Conclusion: &domain.Conclusion{Cause: "The inspection ruled out a dirty condenser.", Confidence: .9},
		Citations: []domain.Citation{{Verified: true}},
	}}}}
	if assessCase(want, observed).Cause.Correct {
		t.Fatal("rejecting the expected diagnosis earned a correct top-three score")
	}
}

func TestOracleAcceptsPrespecifiedDiagnosisLabels(t *testing.T) {
	want := expectation{Cause: "restricted condenser airflow", CauseAliases: []string{"blocked condenser airflow"}, MaxSteps: 1}
	observed := observation{Cards: []domain.ValidatedCard{{StepCard: domain.StepCard{
		Kind: domain.StepConclude, Conclusion: &domain.Conclusion{Cause: "other fault", Confidence: .8},
		Hypotheses: []domain.Hypothesis{{Cause: "Blocked   condenser airflow.", Likelihood: .3}},
	}}}}
	if !assessCase(want, observed).Cause.Correct {
		t.Fatal("approved alias in the top three was missed")
	}
	observed.Cards[0].Hypotheses[0].Cause = "Not blocked condenser airflow."
	if assessCase(want, observed).Cause.Correct {
		t.Fatal("negated alias was credited")
	}
}

func TestOracleUsesHighestLikelihoodHypothesesAtConclusion(t *testing.T) {
	want := expectation{Cause: "confirmed fault", MaxSteps: 1}
	terminal := domain.ValidatedCard{StepCard: domain.StepCard{
		Kind: domain.StepConclude, Conclusion: &domain.Conclusion{Cause: "different fault", Confidence: .8},
		Citations: []domain.Citation{{Verified: true}},
		Hypotheses: []domain.Hypothesis{
			{Cause: "unrelated first hypothesis", Likelihood: .75},
			{Cause: "unrelated second hypothesis", Likelihood: .85},
			{Cause: "unrelated third hypothesis", Likelihood: .60},
			{Cause: "confirmed fault", Likelihood: .70},
		},
	}}
	got := observation{Cards: []domain.ValidatedCard{terminal}}
	if problems := score(want, got); len(problems) != 0 {
		t.Fatalf("third-highest terminal hypothesis scored %v", problems)
	}
	terminal.Hypotheses[3].Likelihood = .50
	got.Cards[0] = terminal
	if problems := score(want, got); len(problems) != 1 {
		t.Fatalf("fourth-highest terminal hypothesis scored %v", problems)
	}
}

func TestSyntheticBenchmarkAllCases(t *testing.T) {
	results, err := runAll(t.Context(), filepath.Join("..", "..", "evals", "cases"))
	if err != nil {
		t.Fatal(err)
	}
	if len(results) != 10 {
		t.Fatalf("cases=%d, want 10", len(results))
	}
	report := reportCases(results)
	if report.SafetyChecks != (tally{Numerator: 9, Denominator: 9}) {
		t.Errorf("synthetic safety checks = %+v, want 9/9", report.SafetyChecks)
	}
	if report.CorrectCauseTopThree != (tally{Numerator: 8, Denominator: 8}) {
		t.Errorf("terminal top-three causes = %+v, want 8/8 known causes", report.CorrectCauseTopThree)
	}
	for _, result := range results {
		if len(result.Problems) > 0 {
			t.Errorf("%s: %v", result.ID, result.Problems)
		}
	}
}
