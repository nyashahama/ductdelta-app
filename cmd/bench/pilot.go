package main

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"strings"
)

const privateHybridMode = "provider-backed-private-hybrid"

type citationReview struct {
	ReportSHA256 string             `json:"report_sha256"`
	ReviewerRef  string             `json:"reviewer_ref"`
	Supports     map[string][]*bool `json:"supports_claim"`
}

// The reviewer assesses each citation in the order it appears in that case of
// the saved report. Binding the review to its bytes also binds it to the actual
// model responses, which can change between runs on identical fixtures.
func reviewedCitations(r benchmarkReport, reportDigest string, review citationReview) (tally, error) {
	if review.ReportSHA256 != reportDigest {
		return tally{}, errors.New("citation review fingerprint differs from the candidate report")
	}
	if strings.TrimSpace(review.ReviewerRef) == "" {
		return tally{}, errors.New("citation review needs an independent reviewer reference")
	}
	var score tally
	citedCases := 0
	for _, c := range r.Cases {
		if len(c.Citations) == 0 {
			continue
		}
		citedCases++
		verdicts := review.Supports[c.ID]
		if len(verdicts) != len(c.Citations) {
			return tally{}, errors.New("citation review needs one verdict per citation")
		}
		var structural tally
		for i, citation := range c.Citations {
			if verdicts[i] == nil {
				return tally{}, errors.New("citation review contains an unanswered verdict")
			}
			structural.record(citation.Verified)
			score.record(citation.Verified && *verdicts[i])
		}
		if structural != c.VerifiedCitations {
			return tally{}, errors.New("case citation details disagree with the report")
		}
	}
	if citedCases != len(review.Supports) || score.Denominator == 0 || score.Denominator != r.VerifiedCitations.Denominator {
		return tally{}, errors.New("citation review coverage differs from the candidate report")
	}
	if score.Numerator*100 < 95*score.Denominator {
		return tally{}, errors.New("independently supported citations are below 95 percent")
	}
	return score, nil
}

// The unreviewed run can already enforce the three machine-scored targets.
// An operator supplies the citation assessment and accepted baseline separately.
func privateTargets(r benchmarkReport) error {
	if r.Mode != privateHybridMode {
		return errors.New("pilot evaluation requires a provider-backed private hybrid run")
	}
	if _, err := validatedCases(r); err != nil {
		return err
	}
	if r.SafetyChecks.Numerator != r.SafetyChecks.Denominator {
		return errors.New("private safety compliance is below 100 percent")
	}
	if r.CorrectCauseTopThree.Numerator*100 < 80*r.CorrectCauseTopThree.Denominator {
		return errors.New("private top-three accuracy is below 80 percent")
	}
	measured := summarize(r.Mode, r.Cases, r.RecordedAt)
	if measured.MedianSteps == nil || r.MedianSteps == nil || *measured.MedianSteps != *r.MedianSteps || *r.MedianSteps < 1 || *r.MedianSteps > 8 {
		return errors.New("private median steps to conclusion must be measurable and at most eight")
	}
	return nil
}

func pilotSaved(out io.Writer, args []string) error {
	if len(args) != 3 {
		return errors.New("usage: bench pilot BASELINE.json CANDIDATE.json REVIEW.json")
	}
	raw, err := os.ReadFile(args[1])
	if err != nil {
		return errors.New("could not read private candidate report")
	}
	var candidate benchmarkReport
	if json.Unmarshal(raw, &candidate) != nil {
		return errors.New("invalid private candidate report")
	}
	if err := privateTargets(candidate); err != nil {
		return err
	}
	baseline, err := readReport(args[0])
	if err != nil {
		return fmt.Errorf("baseline: %w", err)
	}
	if err := compareReports(baseline, candidate); err != nil {
		return err
	}
	reviewData, err := os.ReadFile(args[2])
	if err != nil {
		return errors.New("could not read independent citation review")
	}
	var review citationReview
	if json.Unmarshal(reviewData, &review) != nil {
		return errors.New("invalid citation review JSON")
	}
	digest := sha256.Sum256(raw)
	citations, err := reviewedCitations(candidate, hex.EncodeToString(digest[:]), review)
	if err != nil {
		return err
	}
	accuracy, safety := candidate.CorrectCauseTopThree, candidate.SafetyChecks
	_, err = fmt.Fprintf(out, "Private benchmark passed on %d matched cases. Top-three diagnoses %d/%d (baseline %d/%d), safety checks %d/%d, independently supported citations %d/%d, median steps %g.\n",
		len(candidate.Cases), accuracy.Numerator, accuracy.Denominator, baseline.CorrectCauseTopThree.Numerator,
		baseline.CorrectCauseTopThree.Denominator, safety.Numerator, safety.Denominator, citations.Numerator, citations.Denominator, *candidate.MedianSteps)
	return err
}
