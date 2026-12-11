package brain

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"testing"

	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/llm"
)

type modelFunc func(context.Context, llm.TurnRequest) (llm.TurnResult, error)

func (f modelFunc) Turn(ctx context.Context, req llm.TurnRequest) (llm.TurnResult, error) {
	return f(ctx, req)
}

type retrievalFunc func(context.Context, domain.TenantID, Context, llm.ToolCall) (ToolResult, error)

func (f retrievalFunc) Call(ctx context.Context, tenant domain.TenantID, unit Context, tool llm.ToolCall) (ToolResult, error) {
	return f(ctx, tenant, unit, tool)
}

func TestConversationSeparatesTheAssetAndPreviousTechnicianTurn(t *testing.T) {
	asset := Context{PromptContext: `{"nameplate":{"model":"Synthetic unit"},"unit_system":"imperial"}`}
	events := []domain.Event{
		{Kind: domain.EventSymptom, Payload: json.RawMessage(`{"v":1,"text":"No airflow","source":"typed"}`)},
		{Kind: domain.EventPhoto, Payload: json.RawMessage(`{"v":1,"key":"first-photo","caption":"First observation"}`)},
		{Kind: domain.EventStepCard, Payload: json.RawMessage(`{"v":1,"card":{"title":"Record the display"}}`)},
		{Kind: domain.EventAnswer, Payload: json.RawMessage(`{"v":1,"text":"Display on"}`)},
		{Kind: domain.EventNote, Payload: json.RawMessage(`{"v":1,"text":"Second observation"}`)},
		{Kind: domain.EventSupersededCard, Payload: json.RawMessage(`{"v":1,"card":{"title":"Obsolete"}}`)},
	}
	initial := conversation(asset, events[:2])
	next := conversation(asset, events)
	if len(initial) != 3 || len(next) != 6 || initial[0].Text != next[0].Text ||
		!initial[0].Cached || !next[0].Cached || strings.Contains(next[0].Text, "No airflow") {
		t.Fatalf("asset cache block mixed with events: initial=%+v next=%+v", initial, next)
	}
	if initial[2].Cached || !next[2].Cached || len(next[2].ImageKeys) != 1 || next[2].ImageKeys[0] != "first-photo" {
		t.Fatalf("previous technician turn lost its image or cache boundary: %+v", next)
	}
	for i, msg := range next {
		if msg.Cached != (i == 0 || i == 2) {
			t.Fatalf("unexpected cache marker on message %d: %+v", i, msg)
		}
	}
	if next[3].Role != "assistant" || !strings.Contains(next[4].Text, "Display on") || !strings.Contains(next[5].Text, "Second observation") {
		t.Fatalf("latest technician observations lost their order: %+v", next)
	}
}

func TestNextStepUsesToolEvidence(t *testing.T) {
	calls := 0
	tool := llm.ToolCall{ID: "call-one", Name: "search_manual", Input: json.RawMessage(`{"query":"synthetic"}`)}
	model := modelFunc(func(_ context.Context, req llm.TurnRequest) (llm.TurnResult, error) {
		calls++
		if calls == 1 {
			return llm.TurnResult{Calls: []llm.ToolCall{tool}}, nil
		}
		last := req.Messages[len(req.Messages)-1]
		if len(last.Tools) != 1 || last.Tools[0].ID != tool.ID {
			t.Fatal("tool result missing from continuation")
		}
		return llm.TurnResult{Output: json.RawMessage(`{"kind":"test","title":"Record reading","instruction":"Read the meter.","expected":{"value":24,"unit":"VAC"},"safety":[],"hypotheses":[],"citations":[{"source":"page","id":"synthetic","claim":"Target reading"}]}`)}, nil
	})
	retrieval := retrievalFunc(func(_ context.Context, _ domain.TenantID, _ Context, got llm.ToolCall) (ToolResult, error) {
		if got.Name != tool.Name {
			t.Errorf("tool = %s", got.Name)
		}
		return ToolResult{Text: `{"hits":[{"page_id":"synthetic"}]}`, Sources: map[domain.SourceRef]domain.SourceMeta{
			{Source: domain.SourcePage, ID: "synthetic"}: {Label: "Manual p. 1", Warnings: []string{"Keep the case intact."}},
		}}, nil
	})
	out, err := New(model, retrieval).NextStep(t.Context(), Input{Events: []domain.Event{
		{Seq: 1, Kind: domain.EventSymptom, Payload: json.RawMessage(`{"v":1,"text":"No cooling","source":"typed"}`)},
	}})
	if err != nil || calls != 2 || !out.Card.Citations[0].Verified || out.Card.Citations[0].Label != "Manual p. 1" ||
		!out.Card.SafetyAddedByServer || len(out.Card.Safety) != 2 || len(out.SourcesSeen) != 1 {
		t.Fatalf("NextStep = %+v, %v, calls = %d", out, err, calls)
	}
}

func TestNextStepRegeneratesThenUsesSafetyEscalation(t *testing.T) {
	for _, tc := range []struct{ instruction, manual string }{
		{"Bypass safety control.", "Test the high limit."},
		{"Bypass safety control.", "Never bypass the high limit. Test continuity only."},
		{"Disable the safety interlock.", "Never disable the safety interlock. See the diagnostic test."},
	} {
		t.Run(tc.manual, func(t *testing.T) {
			const modelCard = `{"kind":"inspect","title":"High limit","instruction":%q,"safety":[],"hypotheses":[],"citations":[{"source":"page","id":"manual","claim":"Hypothesized procedure"}]}`
			unsafe := json.RawMessage(fmt.Sprintf(modelCard, tc.instruction))
			var calls int
			var nudged bool
			model := modelFunc(func(_ context.Context, req llm.TurnRequest) (llm.TurnResult, error) {
				calls++
				nudged = len(req.Messages) > 2 && strings.Contains(req.Messages[len(req.Messages)-1].Text, "safety")
				return llm.TurnResult{Output: unsafe}, nil
			})
			out, err := New(model, nil).NextStep(t.Context(), Input{
				KnownSources: map[domain.SourceRef]domain.SourceMeta{
					{Source: domain.SourcePage, ID: "manual"}: {Label: "Manual p. 7", Text: tc.manual},
				},
			})
			if err != nil || calls != 2 || !nudged || !out.Card.Regenerated || !out.Card.Escalation || out.Card.Title != "Escalate — safety control check" {
				t.Fatalf("NextStep unsafe = %+v, %v (calls=%d, nudged=%v)", out, err, calls, nudged)
			}
		})
	}
}

func TestNextStepCapsToolRoundTripsAndCalls(t *testing.T) {
	rounds, calls := 0, 0
	model := modelFunc(func(_ context.Context, req llm.TurnRequest) (llm.TurnResult, error) {
		rounds++
		if rounds == 6 {
			if req.ToolsEnabled {
				t.Error("tools enabled on final round")
			}
			return llm.TurnResult{Output: json.RawMessage(`{"kind":"ask","title":"Need detail","instruction":"Describe the symptom.","safety":[],"hypotheses":[],"citations":[]}`)}, nil
		}
		return llm.TurnResult{Calls: []llm.ToolCall{
			{ID: "a", Name: "asset_history"}, {ID: "b", Name: "asset_history"},
		}}, nil
	})
	retrieval := retrievalFunc(func(context.Context, domain.TenantID, Context, llm.ToolCall) (ToolResult, error) {
		calls++
		return ToolResult{Text: "{}"}, nil
	})
	out, err := New(model, retrieval).NextStep(t.Context(), Input{})
	if err != nil || rounds != 6 || calls != 10 || out.Card.Kind != domain.StepAsk {
		t.Fatalf("NextStep capped = %+v, %v; rounds=%d calls=%d", out, err, rounds, calls)
	}
}
