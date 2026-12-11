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
	events := []Event{{Kind: EventConclusionAccepted, Payload: payload}}
	if !AcceptedFieldConclusion(state, events) {
		t.Fatal("the current accepted conclusion was ignored")
	}
	state.Awaiting.CardSeq = 6
	if AcceptedFieldConclusion(state, events) {
		t.Fatal("the old acceptance was used for a later conclusion")
	}
}
