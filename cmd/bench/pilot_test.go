package main

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/nyashahama/ductdelta-app/internal/domain"
)

func TestBenchmarkPrivatePilotReview(t *testing.T) {
	for _, tc := range []struct{ name, want string }{
		{"at all thresholds", ""},
		{"wrong report", "fingerprint"},
		{"missing assessment", "review"},
		{"null verdict", "review"},
		{"extra case", "review"},
		{"unverified source", "citation"},
		{"fewer than 95 percent supported", "citation"},
		{"below 80 percent", "accuracy"},
		{"too many steps", "median"},
		{"synthetic mode", "private"},
		{"regression despite 80 percent", "regressed"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			dir := t.TempDir()
			save := func(name string, value any) (string, string) {
				t.Helper()
				raw, err := json.Marshal(value)
				if err != nil {
					t.Fatal(err)
				}
				path := filepath.Join(dir, name)
				if err := os.WriteFile(path, raw, 0600); err != nil {
					t.Fatal(err)
				}
				hash := sha256.Sum256(raw)
				return path, hex.EncodeToString(hash[:])
			}
			var cases []caseResult
			verdicts := map[string][]*bool{}
			for i, id := range []string{"private-A", "private-B", "private-C", "private-D", "private-E"} {
				c := caseResult{ID: id, Concluded: true, Steps: 8, caseAssessment: caseAssessment{
					Cause: &causeAssessment{Correct: i != 4}, SafetyChecks: tally{1, 1},
				}}
				for j := 0; j < 4; j++ {
					verified := !(tc.name == "unverified source" && i == 0 && j == 0)
					c.Citations = append(c.Citations, citationCheck{Card: j + 1, Citation: domain.Citation{ID: "source", Verified: verified}})
					c.VerifiedCitations.record(verified)
					supports := !(i == 4 && j == 3)
					verdicts[id] = append(verdicts[id], &supports)
				}
				cases = append(cases, c)
			}
			report := func() benchmarkReport {
				r := summarize("provider-backed-private-hybrid", cases, time.Now())
				r.FixtureSHA256 = strings.Repeat("cd", 32)
				return r
			}
			if tc.name == "regression despite 80 percent" {
				cases[4].Cause.Correct = true
			}
			if tc.name == "below 80 percent" {
				cases[3].Cause.Correct = false
			}
			baseline, _ := save("baseline.json", report())
			cases[4].Cause.Correct = false
			if tc.name == "too many steps" {
				for i := range cases {
					cases[i].Steps = 9
				}
			}
			r := report()
			if tc.name == "synthetic mode" {
				r.Mode = "offline-synthetic"
			}
			candidate, digest := save("candidate.json", r)
			switch tc.name {
			case "wrong report":
				digest = strings.Repeat("01", 32)
			case "missing assessment":
				delete(verdicts, "private-B")
			case "null verdict":
				verdicts["private-C"][1] = nil
			case "extra case":
				verdicts["unknown"] = nil
			case "fewer than 95 percent supported":
				verdicts["private-D"][0] = new(bool)
			}
			review, _ := save("review.json", map[string]any{"report_sha256": digest, "reviewer_ref": "review-1", "supports_claim": verdicts})
			var out bytes.Buffer
			err := pilotSaved(&out, []string{baseline, candidate, review})
			if tc.want == "" && (err != nil || !strings.Contains(out.String(), "19/20")) || tc.want != "" && (err == nil || !strings.Contains(err.Error(), tc.want)) {
				t.Fatalf("out %q, err %v, want %q", out.String(), err, tc.want)
			}
			if strings.Contains(out.String(), "private-A") {
				t.Fatal("pilot gate exposed case details")
			}
		})
	}
}
