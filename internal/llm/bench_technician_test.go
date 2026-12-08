package llm

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/anthropics/anthropic-sdk-go"
	"github.com/anthropics/anthropic-sdk-go/option"
)

func TestBenchFactSelectorUsesPinnedHaikuAndRejectsUnknownIndex(t *testing.T) {
	var requests int
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requests++
		var params struct {
			Model    string `json:"model"`
			Max      int    `json:"max_tokens"`
			Messages []struct {
				Content []struct{ Text string } `json:"content"`
			} `json:"messages"`
			Tools  json.RawMessage `json:"tools"`
			Output json.RawMessage `json:"output_config"`
		}
		if err := json.NewDecoder(r.Body).Decode(&params); err != nil ||
			params.Model != "claude-haiku-5-5" || params.Max != 1024 || len(params.Output) == 0 || len(params.Tools) != 0 ||
			len(params.Messages) != 1 || len(params.Messages[0].Content) != 1 {
			t.Error("wrong selector request")
			w.WriteHeader(400)
			return
		}
		const answer = "The indicator is green."
		var data struct {
			Question     string   `json:"question"`
			Observations []string `json:"observations"`
		}
		if err := json.Unmarshal([]byte(params.Messages[0].Content[0].Text), &data); err != nil ||
			data.Question != "What can you see?" || len(data.Observations) != 1 || data.Observations[0] != answer {
			t.Error("selector did not receive question and observations as data")
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"id": "msg_synthetic", "type": "message", "role": "assistant", "model": "claude-haiku-5-5",
			"stop_reason": "end_turn", "usage": map[string]int{"input_tokens": 10, "output_tokens": 5},
			"content": []map[string]string{{"type": "text", "text": `{"index":2}`}},
		})
	}))
	defer server.Close()
	model := &AnthropicSteps{client: anthropic.NewClient(option.WithoutEnvironmentDefaults(), option.WithBaseURL(server.URL),
		option.WithAPIKey("synthetic"), option.WithHTTPClient(server.Client()), option.WithMaxRetries(0))}
	choice, usage, err := model.SelectBenchFact(t.Context(), "What can you see?", []string{"The indicator is green."})
	if choice != nil || err == nil || usage.Model != "claude-haiku-5-5" || usage.CostUSD <= 0 || requests != 1 {
		t.Fatalf("unexpected selector result: choice=%v usage=%+v calls=%d error=%v", choice, usage, requests, err)
	}
}
