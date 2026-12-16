package domain

import "encoding/json"

// UnsafeTarget identifies an explicit report about a check. Inability to
// obtain a reading, lack of access and missing tools have different meanings.
func UnsafeTarget(e Event) int64 {
	switch e.Kind {
	case EventSkip:
		var p SkipPayload
		if json.Unmarshal(e.Payload, &p) == nil && p.Reason == "unsafe" {
			return p.ForCardSeq
		}
	case EventFeedback:
		var p FeedbackPayload
		if json.Unmarshal(e.Payload, &p) == nil && p.Reason == "unsafe_suggestion" {
			return p.ForCardSeq
		}
	}
	return 0
}

// UnsafeFrom also covers sessions recorded before automatic holds. Suppress
// the flagged direction and any recommendation that might depend on it.
func UnsafeFrom(events []Event) int64 {
	var first int64
	for _, e := range events {
		if target := UnsafeTarget(e); target > 0 && (first == 0 || target < first) {
			first = target
		}
	}
	return first
}

// TechnicianStop is a fixed server response. Never repeat the disputed
// instruction or imply that a lead has already been contacted.
func TechnicianStop() ValidatedCard {
	return ValidatedCard{
		StepCard: StepCard{
			Kind: StepAsk, Title: "Safety concern reported",
			Instruction: "Guided checks have stopped for this visit. Ask a lead to review the risk.",
			Safety:      []string{"Do not perform the flagged check."},
			Citations:   []Citation{}, Hypotheses: []Hypothesis{},
		},
		CardValidation: CardValidation{Escalation: true, TechnicianStopped: true},
	}
}

func allowedWhileStopped(e Event) bool {
	switch e.Kind {
	case EventAbandoned, EventCorrection, EventNote:
		return true
	case EventPhoto, EventAudio:
		var target struct {
			ForCardSeq int64 `json:"for_card_seq"`
		}
		return json.Unmarshal(e.Payload, &target) == nil && target.ForCardSeq == 0
	case EventFeedback:
		var p FeedbackPayload
		return json.Unmarshal(e.Payload, &p) == nil && !p.RequestAlternative
	}
	return false
}
