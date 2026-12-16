package brain

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"testing"

	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/llm"
)

const acceptedReview = `{"source_support":true,"observations_consistent":true,"action_supported":true,"parts_supported":true}`

func TestFrozenHistoryIsNotRepairEvidence(t *testing.T) {
	ctx := Context{PromptContext: `{"nameplate":{"model":"Demo"},"recent_jobs":[{"status":"closed","reported_fault":"No heat","action":"REVOKED","root_cause":"UNVERIFIED","outcome":"held","resolution_notes":"IMPORT"}]}`}
	prefix := conversation(ctx, nil)[0].Text
	if strings.Contains(prefix, "REVOKED") || strings.Contains(prefix, "UNVERIFIED") || strings.Contains(prefix, "held") ||
		strings.Contains(prefix, "IMPORT") || !strings.Contains(prefix, "No heat") || !strings.Contains(prefix, "Demo") {
		t.Fatalf("unexpected history in prompt: %s", prefix)
	}
}

func TestIndependentEvidenceReview(t *testing.T) {
	const proposal = `{"kind":"conclude","title":"Replace display","instruction":"Fit the wall display.","safety":[],"hypotheses":[],"conclusion":{"cause":"Display has failed","action":"Fit the wall display.","confidence":0.98},"citations":[{"source":"page","id":"p2","claim":"Check the fan."}]}`
	const observation = `{"kind":"ask","title":"Describe display","instruction":"What can you see?","safety":[],"hypotheses":[],"citations":[]}`
	const disguised = `{"kind":"ask","title":"Replace display","instruction":"Fit the wall display.","safety":[],"hypotheses":[],"citations":[]}`
	for _, tc := range []struct {
		name, draft, verdict string
		valid, unavailable   bool
	}{
		{name: "real quote does not support this action", draft: proposal, verdict: strings.Replace(acceptedReview, "true", "false", 1)},
		{name: "uncited direction disguised as a question", draft: disguised, verdict: strings.Replace(acceptedReview, `"action_supported":true`, `"action_supported":false`, 1)},
		{name: "missing checks", draft: proposal, verdict: `{"source_support":true}`},
		{name: "invented field", draft: proposal, verdict: strings.TrimSuffix(acceptedReview, "}") + `,"advice":"Install it"}`},
		{name: "duplicate field", draft: proposal, verdict: strings.Replace(acceptedReview, "{", `{"action_supported":false,`, 1)},
		{name: "invalid answer", draft: proposal, verdict: "not a verdict"},
		{name: "unavailable", draft: proposal, unavailable: true},
		{name: "observation", draft: observation, verdict: acceptedReview, valid: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			calls, reserved, recorded := 0, 0, 0
			model := modelFunc(func(_ context.Context, req llm.TurnRequest) (llm.TurnResult, error) {
				calls++
				reply := llm.TurnResult{Usage: llm.TurnUsage{Model: "fixture"}}
				if calls == 1 {
					reply.Output = json.RawMessage(tc.draft)
					return reply, nil
				}
				if req.System == systemPrompt || req.ToolsEnabled || len(req.Messages) != 1 || req.Messages[0].Role != "user" || len(req.Messages[0].Tools) > 0 ||
					!strings.Contains(req.Messages[0].Text, "New reading") || strings.Contains(req.Messages[0].Text, "OBSOLETE") || strings.Contains(req.Messages[0].Text, "DO NOT SEND") ||
					(tc.draft == proposal && !strings.Contains(req.Messages[0].Text, "The display is separate.")) {
					t.Fatalf("review is not isolated or misses the actual evidence: %+v", req)
				}
				if tc.unavailable {
					return llm.TurnResult{}, errors.New("unavailable")
				}
				reply.Output = json.RawMessage(tc.verdict)
				return reply, nil
			})
			out, err := New(model, nil).NextStep(t.Context(), Input{
				Events: []domain.Event{
					{Seq: 1, Kind: domain.EventSymptom, Payload: json.RawMessage(`{"v":1,"text":"Fan issue","source":"typed"}`)},
					{Seq: 2, Kind: domain.EventStepCard, Payload: json.RawMessage(`{"v":1,"step_number":1,"card":{"kind":"ask","title":"What happened?","hypotheses":[{"cause":"DO NOT SEND","likelihood":0.98}]}}`)},
					{Seq: 3, Kind: domain.EventAnswer, Payload: json.RawMessage(`{"v":1,"for_card_seq":2,"text":"OBSOLETE"}`)},
					{Seq: 4, Kind: domain.EventCorrection, Payload: json.RawMessage(`{"v":1,"corrects_seq":3,"replacement":{"v":1,"for_card_seq":2,"text":"New reading"}}`)},
				},
				KnownSources: map[domain.SourceRef]domain.SourceMeta{
					{Source: domain.SourcePage, ID: "p2"}:        {Text: "Check the fan. The display is separate.", Label: "Fan guide p. 2"},
					{Source: domain.SourcePage, ID: "unrelated"}: {Text: "DO NOT SEND"},
				},
				BeforeCall: func(context.Context) error { reserved++; return nil },
				RecordCall: func(context.Context, llm.TurnUsage) (string, error) { recorded++; return fmt.Sprint(recorded), nil },
			})
			if tc.unavailable {
				if err == nil || out.Card.Conclusion != nil || recorded != 1 || reserved != 2 {
					t.Fatalf("review outage = %+v, %v", out, err)
				}
				return
			}
			if err != nil || calls != 2 || reserved != 2 || recorded != 2 || len(out.LLMCallIDs) != 2 || out.Card.Escalation == tc.valid {
				t.Fatalf("review = %+v, calls=%d reserved=%d recorded=%d, %v", out, calls, reserved, recorded, err)
			}
			if !tc.valid && (out.Card.Conclusion != nil || strings.Contains(out.Card.Instruction, "display")) {
				t.Fatal("rejected advice reached technician")
			}
		})
	}
}
