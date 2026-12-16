package main

import (
	"context"
	"encoding/json"
	"net/http/httptest"
	"testing"

	"github.com/nyashahama/ductdelta-app/internal/brain"
	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/llm"
)

// Exercise both streaming requests through the same adapter as a release
// server. Returning a second card in place of a verdict must fail closed.
func TestLoadProviderCompletesTheReview(t *testing.T) {
	server := httptest.NewServer(providerMux())
	defer server.Close()
	model, err := llm.NewAnthropicStepsAt(server.URL, "synthetic", nil)
	if err != nil {
		t.Fatal(err)
	}
	var calls int
	step, err := brain.New(model, nil).NextStep(t.Context(), brain.Input{
		Events:     []domain.Event{{Seq: 1, Kind: domain.EventSymptom, Payload: json.RawMessage(`{"v":1,"text":"Display blank","source":"typed"}`)}},
		RecordCall: func(context.Context, llm.TurnUsage) (string, error) { calls++; return "synthetic", nil },
	})
	if err != nil {
		t.Fatal(err)
	}
	if calls != 2 || step.Card.Title != "Synthetic provider observation" || !step.Card.EvidenceReviewed || step.Card.Escalation {
		t.Fatalf("%d calls, title %q, reviewed %v, escalation %v", calls, step.Card.Title, step.Card.EvidenceReviewed, step.Card.Escalation)
	}
}
