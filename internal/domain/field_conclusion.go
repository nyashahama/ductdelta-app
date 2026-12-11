package domain

// AcceptedFieldConclusion distinguishes the proposed card from the technician's
// explicit decision about the current proposal.
func AcceptedFieldConclusion(state State, events []Event) bool {
	if state.Status != SessionConcluded || state.Awaiting == nil || state.Conclusion == nil {
		return false
	}
	for _, event := range events {
		if event.Kind == EventConclusionAccepted {
			payload, err := decodePayload[ConclusionPayload](event.Payload)
			if err == nil && payload.CardSeq == state.Awaiting.CardSeq {
				return true
			}
		}
	}
	return false
}
