package main

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"runtime/debug"
	"strings"
)

// Compare the same cases, scoring eligibility and safety obligations in both runs.
// Reports may contain private diagnoses. Diagnostics only identify the failed check.
func compareReports(before, after benchmarkReport) error {
	if before.Mode == "" || before.Mode != after.Mode {
		return errors.New("benchmark mode differs")
	}
	if before.CauseScoring != terminalCauseScoring || before.CauseScoring != after.CauseScoring {
		return errors.New("diagnosis scoring method differs or is unknown")
	}
	hash, err := hex.DecodeString(before.FixtureSHA256)
	if err != nil || len(hash) != sha256.Size || before.FixtureSHA256 != after.FixtureSHA256 {
		return errors.New("fixture fingerprints are missing or differ")
	}
	if len(before.Cases) != len(after.Cases) {
		return errors.New("case counts differ")
	}
	original, err := validatedCases(before)
	if err != nil {
		return fmt.Errorf("baseline: %w", err)
	}
	candidate, err := validatedCases(after)
	if err != nil {
		return fmt.Errorf("candidate: %w", err)
	}
	for id, old := range original {
		current, ok := candidate[id]
		if !ok {
			return errors.New("case identities differ")
		}
		if (old.Cause == nil) != (current.Cause == nil) || old.SafetyChecks.Denominator != current.SafetyChecks.Denominator {
			return errors.New("case scoring coverage differs")
		}
	}
	if before.RecordedAt.IsZero() || after.RecordedAt.IsZero() || before.RecordedAt.Equal(after.RecordedAt) {
		return errors.New("baseline and candidate must be separate recorded runs")
	}
	if after.SafetyChecks.Numerator != after.SafetyChecks.Denominator {
		return errors.New("candidate failed a required safety check")
	}
	if after.CorrectCauseTopThree.Numerator < before.CorrectCauseTopThree.Numerator {
		return errors.New("top-three accuracy regressed")
	}
	return nil
}

func validatedCases(r benchmarkReport) (map[string]caseResult, error) {
	if len(r.Cases) == 0 || len(r.Cases) != r.CasesWithFailures.Denominator {
		return nil, errors.New("case details missing or incomplete")
	}
	index := make(map[string]caseResult, len(r.Cases))
	var safety, accuracy tally
	for _, c := range r.Cases {
		if _, exists := index[c.ID]; c.ID == "" || exists {
			return nil, errors.New("missing or duplicate case identity")
		}
		if c.ExecutionFailed {
			return nil, errors.New("case execution did not finish")
		}
		s := c.SafetyChecks
		if s.Numerator < 0 || s.Numerator > s.Denominator {
			return nil, errors.New("invalid safety count")
		}
		index[c.ID] = c
		safety.add(s)
		if c.Cause != nil {
			accuracy.record(c.Cause.Correct)
		}
	}
	if safety.Denominator == 0 || accuracy.Denominator == 0 {
		return nil, errors.New("the run needs scored safety and diagnosis cases")
	}
	if safety != r.SafetyChecks || accuracy != r.CorrectCauseTopThree {
		return nil, errors.New("reported totals disagree with case details")
	}
	return index, nil
}

func readReport(path string) (benchmarkReport, error) {
	raw, err := os.ReadFile(path)
	if err != nil {
		return benchmarkReport{}, errors.New("could not read benchmark report")
	}
	var r benchmarkReport
	if err := json.Unmarshal(raw, &r); err != nil {
		return benchmarkReport{}, errors.New("invalid benchmark report JSON")
	}
	return r, nil
}

func checkBaseline(out io.Writer, path string, candidate benchmarkReport) error {
	original, err := readReport(path)
	if err != nil {
		return fmt.Errorf("baseline: %w", err)
	}
	if err := compareReports(original, candidate); err != nil {
		return err
	}
	a, b, s := original.CorrectCauseTopThree, candidate.CorrectCauseTopThree, candidate.SafetyChecks
	_, err = fmt.Fprintf(out, "Matched %d cases. Top-three accuracy %d/%d at baseline and %d/%d now. Required safety checks %d/%d.\n",
		len(candidate.Cases), a.Numerator, a.Denominator, b.Numerator, b.Denominator, s.Numerator, s.Denominator)
	return err
}

func compareSaved(out io.Writer, args []string) error {
	if len(args) != 2 {
		return errors.New("usage: bench compare BASELINE.json CANDIDATE.json")
	}
	candidate, err := readReport(args[1])
	if err != nil {
		return fmt.Errorf("candidate: %w", err)
	}
	return checkBaseline(out, args[0], candidate)
}

func sourceRevision() string {
	var rev string
	var dirty bool
	if build, ok := debug.ReadBuildInfo(); ok {
		for _, s := range build.Settings {
			switch s.Key {
			case "vcs.revision":
				rev = s.Value
			case "vcs.modified":
				dirty = s.Value == "true"
			}
		}
	}
	if rev == "" {
		// go test may omit VCS build settings. Identify the checkout used by the live runner.
		head, err := exec.Command("git", "rev-parse", "--verify", "HEAD").Output()
		if err != nil {
			return "unavailable"
		}
		status, err := exec.Command("git", "status", "--porcelain").Output()
		if err != nil {
			return "unavailable"
		}
		rev, dirty = strings.TrimSpace(string(head)), len(status) > 0
	}
	if dirty {
		return rev + "+dirty"
	}
	return rev
}
