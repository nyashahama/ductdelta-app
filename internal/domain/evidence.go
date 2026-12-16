package domain

import (
	"strings"
	"unicode"
	"unicode/utf8"
)

// EvidenceExcerpt preserves a whole field that fits. For a longer field, the
// caller supplies at least one extra rune so a cut through an identifier or
// a condition cannot pass for the end of a quote.
func EvidenceExcerpt(text string, limit int) string {
	complete, count := 0, 0
	for i, r := range text {
		if i > 0 && sentenceEnd(text[i-1]) && unicode.IsSpace(r) {
			complete = i
		}
		if count == limit {
			return text[:complete]
		}
		count++
	}
	return text
}

// quotePresent matches complete source sentences. A substring can silently
// drop "do not", a test condition, or a qualification at the end of a line.
// Normalize PDF line wrapping but keep case, punctuation and units intact.
func quotePresent(text, claim string) bool {
	text = strings.Join(strings.Fields(text), " ")
	claim = strings.Join(strings.Fields(claim), " ")
	if claim == "" {
		return false
	}
	for start := 0; start < len(text); {
		i := strings.Index(text[start:], claim)
		if i == -1 {
			break
		}
		i += start
		end := i + len(claim)
		if (i == 0 || i >= 2 && text[i-1] == ' ' && sentenceEnd(text[i-2])) &&
			(end == len(text) || sentenceEnd(text[end-1]) && text[end] == ' ') {
			return true
		}
		start = i + 1
	}
	return false
}

func sentenceEnd(last byte) bool {
	return last == '.' || last == '?' || last == '!'
}

// A similar-looking part can have a different rating. Do not match the
// prefix, suffix, or a revision of the identifier in the source.
func citesPart(claim, part string) bool {
	if strings.TrimSpace(part) != part || part == "" {
		return false
	}
	for start := 0; start < len(claim); {
		i := strings.Index(claim[start:], part)
		if i == -1 {
			break
		}
		i += start
		end := i + len(part)
		left, _ := utf8.DecodeLastRuneInString(claim[:i])
		right, n := utf8.DecodeRuneInString(claim[end:])
		dotTerminator := right == '.' && (end+n == len(claim) || claim[end+n] == ' ')
		if (i == 0 || unicode.IsSpace(left) || strings.ContainsRune("([,;:\"'", left)) &&
			(end == len(claim) || unicode.IsSpace(right) || strings.ContainsRune(")],;:\"'!?", right) || dotTerminator) {
			return true
		}
		start = i + 1
	}
	return false
}

func partsSupported(card StepCard) bool {
	if card.Conclusion == nil {
		return true
	}
	for _, part := range card.Conclusion.Parts {
		found := false
		for _, cite := range card.Citations {
			if cite.Verified && cite.Source == SourcePage && citesPart(cite.Claim, part.PartNumber) {
				found = true
				break
			}
		}
		if !found {
			return false
		}
	}
	return true
}

// InsufficientEvidence builds a new card. No proposed direction, confidence,
// choice, part, or model-authored precaution survives an unsupported finding.
func InsufficientEvidence() ValidatedCard {
	return ValidatedCard{
		StepCard: StepCard{
			Kind:        StepAsk,
			Title:       "More evidence needed",
			Instruction: "The available evidence does not support a recommendation. Review the readings with a lead before deciding on a repair.",
			Safety:      []string{}, Citations: []Citation{}, Hypotheses: []Hypothesis{},
		},
		CardValidation: CardValidation{Escalation: true, UnverifiedClaims: true},
	}
}
