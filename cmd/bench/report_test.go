package main

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
)

func TestBenchmarkReportDistinguishesStructuralAndSemanticCitationResults(t *testing.T) {
	cases, err := runAll(t.Context(), filepath.Join("..", "..", "evals", "cases"))
	if err != nil {
		t.Fatal(err)
	}
	raw, err := json.Marshal(reportCases(cases))
	if err != nil {
		t.Fatal(err)
	}
	var report map[string]json.RawMessage
	if err := json.Unmarshal(raw, &report); err != nil {
		t.Fatal(err)
	}
	for _, key := range []string{"structurally_verified_citations", "part_hits", "conclusions", "median_steps_to_conclusion", "case_latency_p95_ms"} {
		if len(report[key]) == 0 || string(report[key]) == "null" {
			t.Errorf("missing aggregate %s", key)
		}
	}
	if string(report["semantic_citation_validity"]) != "null" {
		t.Fatal("semantic citation validity must be explicitly unreviewed")
	}
	if string(report["model_usage"]) != "null" {
		t.Fatal("offline benchmark has no paid model usage")
	}
}

func TestBenchmarkWritesSeparateOwnerOnlyArtifactsWithoutPrivateConsoleData(t *testing.T) {
	report := reportCases([]caseResult{{ID: "fixture-private", Steps: 4, Concluded: true, Usage: &benchmarkUsage{CostUSD: .1, UnresolvedUSD: .2},
		caseAssessment: caseAssessment{Problems: []string{"failure with private data"}}}})
	dir := t.TempDir()
	var first string
	for range 2 {
		path, err := writeResult(dir, report)
		if err != nil || first == path {
			t.Fatalf("result path = %q, prior = %q, error = %v", path, first, err)
		}
		first = path
		info, err := os.Stat(path)
		if err != nil || info.Mode().Perm() != 0600 {
			t.Fatalf("private artifact mode = %v, %v", info, err)
		}
		raw, err := os.ReadFile(path)
		if err != nil || !bytes.Contains(raw, []byte("failure with private data")) {
			t.Fatal("missing failed outcome in private artifact")
		}
	}
	var summary bytes.Buffer
	if err := summaryTable(&summary, report); err != nil {
		t.Fatal(err)
	}
	if bytes.Contains(summary.Bytes(), []byte("private")) || !bytes.Contains(summary.Bytes(), []byte("$0.100000 / $0.200000")) {
		t.Fatalf("summary omitted aggregate usage or included private data: %q", summary.String())
	}
}
