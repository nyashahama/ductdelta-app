package llm

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestAnalyzeScannedManual(t *testing.T) {
	calls := 0
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var in struct {
			Model    string `json:"model"`
			Messages []struct {
				Content []struct{ Type, Text string } `json:"content"`
			} `json:"messages"`
			OutputConfig map[string]any `json:"output_config"`
		}
		if err := json.NewDecoder(r.Body).Decode(&in); err != nil {
			t.Error(err)
		}
		if in.Model != "claude-haiku-5-5" || in.OutputConfig["format"] == nil {
			t.Errorf("wrong model or missing output schema: %+v", in)
		}
		if r.URL.Path != "/v1/messages" || r.Header.Get("X-Api-Key") != "synthetic" {
			t.Errorf("unexpected request %s", r.URL.Path)
		}
		for _, message := range in.Messages {
			for _, block := range message.Content {
				if block.Type == "text" && strings.TrimSpace(block.Text) == "" {
					t.Error("sent an empty text block for an image-only page")
				}
			}
		}
		calls++
		output := []string{`{"text":"WARNING: disconnect the supply. Fault E33."}`, `{"kind":"fault_table","warnings":["WARNING: disconnect the supply."]}`, `{"rows":[{"code":"E33","meaning":"Synthetic fault","probable_causes":["Synthetic cause"]}]}`}
		if calls > len(output) {
			t.Error("unexpected model call")
			w.WriteHeader(500)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"id": "msg_synthetic", "type": "message", "role": "assistant", "model": "claude-haiku-5-5",
			"stop_reason": "end_turn", "usage": map[string]int{"input_tokens": 100, "output_tokens": 20},
			"content": []map[string]string{{"type": "text", "text": output[calls-1]}},
		})
	}))
	defer server.Close()
	a, err := NewManualAnalyzer(server.URL, "synthetic", server.Client())
	if err != nil {
		t.Fatal(err)
	}
	got, err := a.Analyze(t.Context(), "", []byte("synthetic picture"), nil)
	if err != nil || got.TextSource != "vision" || got.Kind != "fault_table" || len(got.Faults) != 1 || got.Faults[0].Code != "E33" || len(got.Warnings) != 1 {
		t.Fatalf("manual analysis = %+v, %v", got, err)
	}
}
