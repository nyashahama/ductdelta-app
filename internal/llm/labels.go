package llm

import "context"

// CallbackInput limits the evidence shared with the relatedness classifier.
type CallbackInput struct {
	OriginalSymptom string `json:"original_symptom"`
	OriginalCause   string `json:"original_cause"`
	OriginalAction  string `json:"original_action"`
	LaterFault      string `json:"later_fault"`
	DaysAfter       int    `json:"days_after"`
}

type CallbackDecision struct {
	Related   bool   `json:"related"`
	Rationale string `json:"rationale"`
}

type CallbackModel interface {
	ClassifyCallback(context.Context, CallbackInput) (CallbackDecision, TurnUsage, error)
}
