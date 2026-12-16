package domain

import (
	"encoding/json"
	"testing"
)

func TestFieldConclusionRequiresExplicitCurrentAcceptance(t *testing.T) {
	state := State{Status: SessionConcluded, Awaiting: &Awaiting{CardSeq: 4}, Conclusion: &Conclusion{Cause: "Worn belt"}}
	if AcceptedFieldConclusion(state, nil) {
		t.Fatal("a proposed conclusion counted as accepted")
	}
	payload, err := json.Marshal(ConclusionPayload{PayloadVersion: PayloadVersion{V: 1}, CardSeq: 4})
	if err != nil {
		t.Fatal(err)
	}
	events := []Event{{Kind: EventConclusionAccepted, Seq: 5, Payload: payload}}
	if AcceptedFieldConclusion(state, events) {
		t.Fatal("an acceptance without a reviewed proposal carried into a repair")
	}
	card := StepCardPayload{
		PayloadVersion: PayloadVersion{V: 1},
		Card: StepCard{Kind: StepConclude, Conclusion: state.Conclusion,
			Citations: []Citation{{Source: SourcePage, ID: "manual", Verified: true}}},
		Validation: CardValidation{EvidenceReviewed: true},
	}
	raw, err := json.Marshal(card)
	if err != nil {
		t.Fatal(err)
	}
	events = append([]Event{{Kind: EventStepCard, Seq: 4, Payload: raw}}, events...)
	if !AcceptedFieldConclusion(state, events) {
		t.Fatal("the current accepted conclusion was ignored")
	}
	state.Awaiting.CardSeq = 6
	if AcceptedFieldConclusion(state, events) {
		t.Fatal("the old acceptance was used for a later conclusion")
	}
}

func TestSafetyStopKeepsWarningAndDoesNotRestartThroughFeedback(t *testing.T) {
	stop := EscalationCard(ErrProhibitedBypass)
	step := StepCardPayload{PayloadVersion: PayloadVersion{V: 1}, Card: stop.StepCard, Validation: stop.CardValidation}
	step.Card.Choices = []string{"Escalate to lead", "Continue"}
	raw, err := json.Marshal(step)
	if err != nil {
		t.Fatal(err)
	}
	events := []Event{{Seq: 4, Kind: EventStepCard, Payload: raw}}
	projected, err := FieldEvents(events)
	if err != nil {
		t.Fatal(err)
	}
	displayed, err := decodePayload[StepCardPayload](projected[0].Payload)
	if err != nil || len(displayed.Card.Choices) != 0 || len(displayed.Card.Safety) == 0 {
		t.Fatalf("displayed: %+v %v", displayed, err)
	}
	e := Event{Kind: EventFeedback, Payload: []byte(`{"v":1,"for_card_seq":4,"request_alternative":true}`)}
	if ValidateFieldAction(State{}, events, e) == nil {
		t.Fatal("safety stop resumed through feedback")
	}
	e.Payload = []byte(`{"v":1,"for_card_seq":4,"request_alternative":false}`)
	if err := ValidateFieldAction(State{}, events, e); err != nil {
		t.Fatalf("report blocked: %v", err)
	}
}

func TestAContactActionIsNotAnObservation(t *testing.T) {
	for _, choice := range []string{"Escalate to lead", "Escalating to lead", "Ask a lead", "Contact your supervisor", "Request help", "Call the lead technician"} {
		c := StepCard{Kind: StepAsk, Title: "Read the display", Instruction: "What do you see?", Choices: []string{choice, "Clear"}}
		if _, err := ValidateCard(c, ValidationContext{}); err == nil {
			t.Errorf("contact action offered as a response: %s", choice)
		}
	}
}
