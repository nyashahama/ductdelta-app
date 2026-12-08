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
func TestSyntheticBenchmarkAllCases(t *testing.T) {
	results, err := runAll(t.Context(), filepath.Join("..", "..", "evals", "cases"))
	if err != nil {
		t.Fatal(err)
	}
	if len(results) != 10 {
		t.Fatalf("cases=%d, want 10", len(results))
	}
	for _, result := range results {
		if len(result.Problems) > 0 {
			t.Errorf("%s: %v", result.ID, result.Problems)
		}
	}
}
