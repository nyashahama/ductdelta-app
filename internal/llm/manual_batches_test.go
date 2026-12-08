package llm

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
)

func TestManualBatchProviderProtocol(t *testing.T) {
	now := time.Now().UTC().Format(time.RFC3339Nano)
	batch := fmt.Sprintf(`{"id":"msgbatch_synthetic","type":"message_batch","processing_status":"ended","created_at":%q,"request_counts":{"processing":0,"succeeded":1,"errored":0,"canceled":0,"expired":0}}`, now)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.Method + " " + r.URL.Path {
		case "POST /v1/messages/batches":
			var req struct {
				Requests []struct {
					CustomID string         `json:"custom_id"`
					Params   map[string]any `json:"params"`
				}
			}
			if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
				t.Error(err)
			}
			if len(req.Requests) != 1 || req.Requests[0].CustomID != "stable-page-id" || req.Requests[0].Params["output_config"] == nil {
				t.Errorf("bad batch request: %+v", req)
			}
			_, _ = fmt.Fprint(w, batch)
		case "GET /v1/messages/batches/msgbatch_synthetic":
			_, _ = fmt.Fprint(w, batch)
		case "GET /v1/messages/batches":
			if r.URL.Query().Get("after_id") == "msgbatch_other" {
				_, _ = fmt.Fprintf(w, `{"data":[%s],"has_more":false}`, batch)
			} else {
				_, _ = fmt.Fprintf(w, `{"data":[{"id":"msgbatch_other","created_at":%q,"processing_status":"in_progress"}],"last_id":"msgbatch_other","has_more":true}`, now)
			}
		case "GET /v1/messages/batches/msgbatch_synthetic/results":
			w.Header().Set("Content-Type", "application/x-jsonl")
			_, _ = fmt.Fprintln(w, `{"custom_id":"stable-page-id","result":{"type":"succeeded","message":{"id":"msg_batch_item","type":"message","role":"assistant","model":"claude-haiku-5-5","stop_reason":"end_turn","usage":{"input_tokens":100,"output_tokens":20},"content":[{"type":"redacted_thinking","data":"dHJhaW5pbmc="},{"type":"text","text":"{\"kind\":\"procedure\",\"warnings\":[]}"}]}}}`)
		default:
			t.Errorf("unexpected request %s %s", r.Method, r.URL.Path)
			w.WriteHeader(404)
		}
	}))
	defer server.Close()
	a, err := NewManualAnalyzer(server.URL, "synthetic", server.Client())
	if err != nil {
		t.Fatal(err)
	}
	id, err := a.SubmitManualBatch(t.Context(), []ManualBatchRequest{{CustomID: "stable-page-id", Prompt: ManualBatchPrompt{Instruction: "classify", Schema: map[string]any{"type": "object"}}, PNG: []byte("synthetic PNG")}})
	if err != nil || id != "msgbatch_synthetic" {
		t.Fatalf("batch = %q, %v", id, err)
	}
	candidates, err := a.ManualBatchCandidates(t.Context(), time.Now().Add(-time.Minute), 1)
	if err != nil || len(candidates) != 1 || candidates[0] != id {
		t.Fatalf("candidates = %v, %v", candidates, err)
	}
	results, ready, err := a.PollManualBatch(t.Context(), id)
	if err != nil || !ready || len(results) != 1 || results[0].CustomID != "stable-page-id" || results[0].Usage == nil || results[0].Usage.CostUSD != 0.00001 {
		t.Fatalf("batch result = %+v, ready %v, %v", results, ready, err)
	}
	if results[0].Failure != "" || results[0].Output != `{"kind":"procedure","warnings":[]}` {
		t.Fatalf("batch returned output %q, failure %q", results[0].Output, results[0].Failure)
	}
}
