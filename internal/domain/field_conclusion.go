package domain

import (
	"encoding/json"
	"slices"
)

// ReviewedForField requires both the independent review and every applicable
// source check. A question can collect an observation without asserting a fact.
func (p StepCardPayload) ReviewedForField() bool {
	return p.Validation.EvidenceReviewed && !p.Validation.UnverifiedClaims && !p.Validation.Escalation && !p.Validation.TechnicianStopped &&
		(p.Card.Kind == StepAsk || len(p.Card.Citations) != 0) &&
		!slices.ContainsFunc(p.Card.Citations, func(c Citation) bool { return !c.Verified })
}

// FieldStep replaces old or unsupported directions at read time. It preserves
// the target of observations and corrections. Only the server's fixed stop
// messages can reach the field without a positive review.
func (p StepCardPayload) FieldStep() StepCardPayload {
	if p.ReviewedForField() {
		return p
	}
	stop := InsufficientEvidence()
	switch {
	case p.Validation.TechnicianStopped:
		stop = TechnicianStop()
		p.SourceRefs = nil
	case p.Validation.Escalation && !p.Validation.UnverifiedClaims:
		switch {
		case p.StepNumber > MaxSessionSteps:
			stop = EscalationCard(nil)
		case p.Card.Title == EscalationCard(ErrProhibitedBypass).Title:
			stop = EscalationCard(ErrProhibitedBypass)
		default:
			stop = EscalationCard(ErrInvalidCard)
		}
	case p.Validation.Escalation && p.Validation.SafetyAddedByServer:
		stop.Safety = p.Card.Safety
		stop.SafetyAddedByServer = true
	}
	stop.Regenerated = p.Validation.Regenerated
	p.Card, p.Validation = stop.StepCard, stop.CardValidation
	return p
}

// FieldEvents returns a client projection, leaving the immutable log available
// for audit and the reducer. Superseded attempts get the same treatment.
func FieldEvents(events []Event) ([]Event, error) {
	out := slices.Clone(events)
	stopped := UnsafeFrom(events)
	for i, event := range events {
		if event.Kind != EventStepCard && event.Kind != EventSupersededCard {
			continue
		}
		p, err := decodePayload[SupersededCardPayload](event.Payload)
		if err != nil {
			return nil, err
		}
		if stopped != 0 && event.Seq >= stopped {
			p.Validation.TechnicianStopped = true
		} else if p.ReviewedForField() {
			continue
		}
		p.StepCardPayload = p.FieldStep()
		if event.Kind == EventStepCard {
			out[i].Payload, err = json.Marshal(p.StepCardPayload)
		} else {
			out[i].Payload, err = json.Marshal(p)
		}
		if err != nil {
			return nil, err
		}
	}
	return out, nil
}

func stepFor(events []Event, seq int64) (StepCardPayload, bool) {
	for i := len(events) - 1; i >= 0; i-- {
		if events[i].Seq == seq && events[i].Kind == EventStepCard {
			p, err := decodePayload[StepCardPayload](events[i].Payload)
			return p, err == nil
		}
	}
	return StepCardPayload{}, false
}

// ValidateFieldAction runs after idempotent replay and before new writes.
// Retain genuine offline observations from older phones. An escalation
// choice or a voice response to a stop is never a diagnostic observation.
func ValidateFieldAction(state State, events []Event, event Event) error {
	if UnsafeFrom(events) != 0 && !allowedWhileStopped(event) {
		return ErrInvalidTransition
	}
	switch event.Kind {
	case EventConclusionAccepted:
		if !reviewedConclusion(state, events) {
			return ErrInvalidTransition
		}
	case EventFeedback:
		feedback, err := decodePayload[FeedbackPayload](event.Payload)
		if err != nil {
			return err
		}
		if feedback.RequestAlternative && UnsafeTarget(event) == 0 {
			p, ok := stepFor(events, feedback.ForCardSeq)
			if !ok || p.Validation.Escalation && !p.Validation.UnverifiedClaims {
				return ErrInvalidTransition
			}
			if state.Awaiting != nil && state.Awaiting.CardSeq != feedback.ForCardSeq {
				return ErrInvalidTransition
			}
		}
	case EventAnswer, EventAudio, EventSkip:
		var target struct {
			ForCardSeq int64 `json:"for_card_seq"`
		}
		if err := json.Unmarshal(event.Payload, &target); err != nil {
			return ErrBadRequest
		}
		if p, ok := stepFor(events, target.ForCardSeq); ok && (p.Validation.Escalation || p.Validation.UnverifiedClaims) {
			return ErrInvalidTransition
		}
	}
	return nil
}

func reviewedConclusion(state State, events []Event) bool {
	if state.Status != SessionConcluded || state.Awaiting == nil || state.Conclusion == nil || UnsafeFrom(events) != 0 {
		return false
	}
	p, ok := stepFor(events, state.Awaiting.CardSeq)
	return ok && p.Card.Kind == StepConclude && p.Card.Conclusion != nil && p.ReviewedForField()
}

// AcceptedFieldConclusion distinguishes the proposed card from the technician's
// explicit decision about the current reviewed proposal.
func AcceptedFieldConclusion(state State, events []Event) bool {
	if !reviewedConclusion(state, events) {
		return false
	}
	for _, event := range events {
		if event.Kind == EventConclusionAccepted && event.Seq > state.Awaiting.CardSeq {
			payload, err := decodePayload[ConclusionPayload](event.Payload)
			if err == nil && payload.CardSeq == state.Awaiting.CardSeq {
				return true
			}
		}
	}
	return false
}
