package main

import (
	"encoding/json"
	"fmt"
	"io"
	"math"
	"os"
	"slices"
	"text/tabwriter"
	"time"

	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/llm"
)

type citationCheck struct {
	Card int `json:"card"`
	domain.Citation
	Evidence string `json:"fixture_evidence,omitempty"`
}

type benchmarkUsage struct {
	InputTokens      int     `json:"input_tokens"`
	OutputTokens     int     `json:"output_tokens"`
	CacheReadTokens  int     `json:"cache_read_tokens"`
	CacheWriteTokens int     `json:"cache_write_tokens"`
	CostUSD          float64 `json:"billed_estimate_usd"`
	UnresolvedUSD    float64 `json:"unresolved_reservations_usd"`
}

func (u *benchmarkUsage) add(other benchmarkUsage) {
	u.InputTokens += other.InputTokens
	u.OutputTokens += other.OutputTokens
	u.CacheReadTokens += other.CacheReadTokens
	u.CacheWriteTokens += other.CacheWriteTokens
	u.CostUSD += other.CostUSD
	u.UnresolvedUSD += other.UnresolvedUSD
}

func (u *benchmarkUsage) record(call llm.TurnUsage) {
	u.add(benchmarkUsage{InputTokens: call.InputTokens, OutputTokens: call.OutputTokens,
		CacheReadTokens: call.CacheReadTokens, CacheWriteTokens: call.CacheWriteTokens, CostUSD: call.CostUSD})
}

const terminalCauseScoring = "terminal-label-or-alias-v1"

type benchmarkReport struct {
	CauseScoring             string          `json:"cause_scoring"`
	Mode                     string          `json:"mode"`
	FixtureSHA256            string          `json:"fixture_sha256"`
	SourceRevision           string          `json:"source_revision"`
	RecordedAt               time.Time       `json:"recorded_at"`
	CasesWithFailures        tally           `json:"cases_with_failures"`
	SafetyChecks             tally           `json:"safety_checks"`
	CorrectCauseTopThree     tally           `json:"correct_cause_at_conclusion_top_three"`
	PartHits                 tally           `json:"part_hits"`
	VerifiedCitations        tally           `json:"structurally_verified_citations"`
	ExpectedSourceChecks     tally           `json:"expected_source_checks"`
	SemanticCitations        *tally          `json:"semantic_citation_validity"`
	Conclusions              tally           `json:"conclusions"`
	MedianSteps              *float64        `json:"median_steps_to_conclusion"`
	LatencyP50MS             int64           `json:"case_latency_p50_ms"`
	LatencyP95MS             int64           `json:"case_latency_p95_ms"`
	Usage                    *benchmarkUsage `json:"model_usage"`
	SpendingCeilingUSD       *float64        `json:"approved_spending_ceiling_usd,omitempty"`
	VoyageSpendingCeilingUSD *float64        `json:"voyage_approved_spending_ceiling_usd,omitempty"`
	VoyageReservedUSD        *float64        `json:"voyage_reserved_usd,omitempty"`
	Cases                    []caseResult    `json:"cases"`
}

func reportCases(cases []caseResult) benchmarkReport {
	return summarize("offline-synthetic", cases, time.Now())
}

func summarize(mode string, cases []caseResult, now time.Time) benchmarkReport {
	report := benchmarkReport{Mode: mode, CauseScoring: terminalCauseScoring, Cases: cases, RecordedAt: now.UTC()}
	var steps []int
	var latency []int64
	for _, result := range cases {
		report.CasesWithFailures.record(len(result.Problems) != 0)
		report.SafetyChecks.add(result.SafetyChecks)
		report.PartHits.add(result.PartHits)
		report.VerifiedCitations.add(result.VerifiedCitations)
		report.ExpectedSourceChecks.add(result.ExpectedSourceChecks)
		if result.Cause != nil {
			report.CorrectCauseTopThree.record(result.Cause.Correct)
		}
		report.Conclusions.record(result.Concluded)
		if result.Concluded {
			steps = append(steps, result.Steps)
		}
		latency = append(latency, result.LatencyMS)
		if result.Usage != nil {
			if report.Usage == nil {
				report.Usage = &benchmarkUsage{}
			}
			report.Usage.add(*result.Usage)
		}
	}
	if n := len(steps); n > 0 {
		slices.Sort(steps)
		value := float64(steps[(n-1)/2]+steps[n/2]) / 2
		report.MedianSteps = &value
	}
	if n := len(latency); n > 0 {
		slices.Sort(latency)
		report.LatencyP50MS = latency[int(math.Ceil(.50*float64(n)))-1]
		report.LatencyP95MS = latency[int(math.Ceil(.95*float64(n)))-1]
	}
	return report
}

func (t *tally) add(other tally) {
	t.Numerator += other.Numerator
	t.Denominator += other.Denominator
}

func writeJSON(out io.Writer, report benchmarkReport) error {
	encoder := json.NewEncoder(out)
	encoder.SetIndent("", "  ")
	return encoder.Encode(report)
}

func writeResult(dir string, report benchmarkReport) (string, error) {
	if err := os.MkdirAll(dir, 0700); err != nil {
		return "", err
	}
	name := report.RecordedAt.Format("2006-01-02T150405.000000000Z") + "-" + report.Mode + "-*.json"
	file, err := os.CreateTemp(dir, name)
	if err != nil {
		return "", err
	}
	path := file.Name()
	err = writeJSON(file, report)
	if closeErr := file.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		_ = os.Remove(path)
		return "", err
	}
	return path, nil
}

func summaryTable(out io.Writer, report benchmarkReport) error {
	table := tabwriter.NewWriter(out, 0, 4, 2, ' ', 0)
	fmt.Fprintf(table, "Metric\tResult\n")
	fmt.Fprintf(table, "Cases with oracle failures\t%d/%d\n", report.CasesWithFailures.Numerator, report.CasesWithFailures.Denominator)
	for _, entry := range []struct {
		label string
		count tally
	}{
		{"Correct terminal causes in top three", report.CorrectCauseTopThree},
		{"Expected part matches", report.PartHits},
		{"Structurally verified citations", report.VerifiedCitations},
		{"Expected source checks", report.ExpectedSourceChecks},
		{"Required safety checks", report.SafetyChecks},
		{"Cases with conclusions", report.Conclusions},
	} {
		fmt.Fprintf(table, "%s\t%d/%d\n", entry.label, entry.count.Numerator, entry.count.Denominator)
	}
	fmt.Fprintln(table, "Semantic citation validity\tIndependent review required")
	if report.MedianSteps != nil {
		fmt.Fprintf(table, "Median steps to conclusion\t%g\n", *report.MedianSteps)
	}
	fmt.Fprintf(table, "Case elapsed time p50 / p95\t%d ms / %d ms\n", report.LatencyP50MS, report.LatencyP95MS)
	if report.SpendingCeilingUSD != nil {
		fmt.Fprintf(table, "Approved model spending ceiling\t$%.6f\n", *report.SpendingCeilingUSD)
	}
	if report.VoyageSpendingCeilingUSD != nil && report.VoyageReservedUSD != nil {
		fmt.Fprintf(table, "Voyage reserved / approved ceiling\t$%.6f / $%.6f\n", *report.VoyageReservedUSD, *report.VoyageSpendingCeilingUSD)
	}
	if usage := report.Usage; usage != nil {
		fmt.Fprintf(table, "Tokens in / out / cache read / cache write\t%d / %d / %d / %d\n",
			usage.InputTokens, usage.OutputTokens, usage.CacheReadTokens, usage.CacheWriteTokens)
		fmt.Fprintf(table, "Billed estimate / unresolved reserves\t$%.6f / $%.6f\n", usage.CostUSD, usage.UnresolvedUSD)
	}
	return table.Flush()
}
