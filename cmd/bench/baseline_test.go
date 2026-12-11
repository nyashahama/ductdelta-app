package main

import (
	"strings"
	"testing"
)

func TestBenchmarkComparison(t *testing.T) {
	measured := func() benchmarkReport {
		cases := []caseResult{
			{ID: "a", caseAssessment: caseAssessment{Cause: &causeAssessment{Correct: true}, SafetyChecks: tally{1, 1}}},
			{ID: "b", caseAssessment: caseAssessment{Cause: &causeAssessment{Correct: false}}},
			{ID: "safety-only", caseAssessment: caseAssessment{SafetyChecks: tally{2, 2}}},
		}
		r := reportCases(cases)
		r.Mode, r.FixtureSHA256 = "provider-backed-private-hybrid", strings.Repeat("af", 32)
		return r
	}
	for _, tc := range []struct {
		name   string
		change func(*benchmarkReport)
		want   string
	}{
		{"same accuracy with different correct case", func(r *benchmarkReport) {
			r.Cases[0].Cause.Correct, r.Cases[1].Cause.Correct = false, true
		}, ""},
		{"reordered cases", func(r *benchmarkReport) { r.Cases[0], r.Cases[2] = r.Cases[2], r.Cases[0] }, ""},
		{"lower accuracy", func(r *benchmarkReport) { r.Cases[0].Cause.Correct = false; r.CorrectCauseTopThree.Numerator-- }, "accuracy"},
		{"dropped safety check", func(r *benchmarkReport) { r.Cases[2].SafetyChecks = tally{1, 1}; r.SafetyChecks = tally{2, 2} }, "coverage"},
		{"unsafe candidate", func(r *benchmarkReport) { r.Cases[0].SafetyChecks.Numerator--; r.SafetyChecks.Numerator-- }, "safety"},
		{"different scoring method", func(r *benchmarkReport) { r.CauseScoring = "substring" }, "scoring"},
		{"different mode", func(r *benchmarkReport) { r.Mode = "offline-synthetic" }, "mode"},
		{"different corpus", func(r *benchmarkReport) { r.FixtureSHA256 = strings.Repeat("ab", 32) }, "fixture"},
		{"no fingerprint", func(r *benchmarkReport) { r.FixtureSHA256 = "" }, "fixture"},
		{"missing case", func(r *benchmarkReport) { r.Cases = r.Cases[:2] }, "case"},
		{"unscored cause", func(r *benchmarkReport) { r.Cases[1].Cause = nil; r.CorrectCauseTopThree.Denominator-- }, "coverage"},
		{"private case duplicate", func(r *benchmarkReport) { r.Cases[1].ID = r.Cases[0].ID }, "case"},
		{"headline and case disagreement", func(r *benchmarkReport) { r.CorrectCauseTopThree = tally{2, 2} }, "totals"},
		{"interrupted run", func(r *benchmarkReport) { r.Cases[1].ExecutionFailed = true }, "execution"},
		{"redacted report", func(r *benchmarkReport) { r.Cases = nil }, "case"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			before, after := measured(), measured()
			tc.change(&after)
			err := compareReports(before, after)
			if tc.want == "" && err != nil || tc.want != "" && (err == nil || !strings.Contains(err.Error(), tc.want)) {
				t.Fatalf("got %v, expected %q", err, tc.want)
			}
		})
	}

	t.Run("candidate compared to its own report", func(t *testing.T) {
		r := measured()
		if err := compareReports(r, r); err == nil || !strings.Contains(err.Error(), "separate") {
			t.Fatalf("comparing one measured run to itself returned %v", err)
		}
	})
	for _, unscored := range []string{"safety", "accuracy"} {
		t.Run("empty "+unscored, func(t *testing.T) {
			r := measured()
			for i := range r.Cases {
				if unscored == "safety" {
					r.Cases[i].SafetyChecks = tally{}
				} else {
					r.Cases[i].Cause = nil
				}
			}
			if unscored == "safety" {
				r.SafetyChecks = tally{}
			} else {
				r.CorrectCauseTopThree = tally{}
			}
			candidate := r
			candidate.RecordedAt = candidate.RecordedAt.Add(1)
			if err := compareReports(r, candidate); err == nil || !strings.Contains(err.Error(), "scored") {
				t.Fatal("unscored benchmark was accepted")
			}
		})
	}
}
