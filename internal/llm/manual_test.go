package llm

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/anthropics/anthropic-sdk-go"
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
			"content": []map[string]string{
				{"type": "thinking", "thinking": "", "signature": "synthetic"},
				{"type": "text", "text": output[calls-1]},
			},
		})
	}))
	defer server.Close()
	a, err := NewManualAnalyzer(server.URL, "synthetic", server.Client())
	if err != nil {
		t.Fatal(err)
	}
	wantPurposes := []string{"transcribe_page", "classify_page", "extract_page"}
	var admitted, settled int
	got, err := a.Analyze(t.Context(), "", []byte("synthetic picture"), func(_ context.Context, purpose string, maximum float64) (func(context.Context, TurnUsage) error, error) {
		if admitted >= len(wantPurposes) || purpose != wantPurposes[admitted] || maximum < 1.1 {
			t.Fatalf("unexpected reservation %q, $%g", purpose, maximum)
		}
		admitted++
		return func(_ context.Context, usage TurnUsage) error {
			if usage.CostUSD <= 0 || usage.InputTokens != 100 {
				t.Errorf("unexpected settled usage %+v", usage)
			}
			settled++
			return nil
		}, nil
	})
	if admitted != 3 || settled != 3 {
		t.Fatalf("physical model calls admitted %d, settled %d", admitted, settled)
	}
	if err != nil || got.TextSource != "vision" || got.Kind != "fault_table" || len(got.Faults) != 1 || got.Faults[0].Code != "E33" || len(got.Warnings) != 1 {
		t.Fatalf("manual analysis = %+v, %v", got, err)
	}
}

func TestManualMessageText(t *testing.T) {
	const answer = `{"kind":"procedure","warnings":[]}`
	for _, tc := range []struct {
		name   string
		stop   anthropic.StopReason
		blocks []string
		valid  bool
	}{
		{"plain", "end_turn", []string{"text"}, true},
		{"thinking before answer", "end_turn", []string{"thinking", "text"}, true},
		{"redacted before answer", "end_turn", []string{"redacted_thinking", "text"}, true},
		{"both before answer", "end_turn", []string{"thinking", "redacted_thinking", "text"}, true},
		{"missing answer", "end_turn", []string{"thinking"}, false},
		{"two answers", "end_turn", []string{"text", "text"}, false},
		{"unexpected tool", "end_turn", []string{"tool_use", "text"}, false},
		{"trailing block", "end_turn", []string{"text", "thinking"}, false},
		{"refusal", "refusal", []string{"thinking", "text"}, false},
		{"truncated", "max_tokens", []string{"thinking", "text"}, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			msg := anthropic.Message{StopReason: tc.stop}
			for _, kind := range tc.blocks {
				block := anthropic.ContentBlockUnion{Type: kind}
				if kind == "text" {
					block.Text = answer
				}
				msg.Content = append(msg.Content, block)
			}
			got, err := manualMessageText(msg)
			want := ""
			if tc.valid {
				want = answer
			}
			if (err == nil) != tc.valid || got != want {
				t.Fatalf("manual answer=%q error=%v", got, err)
			}
		})
	}
}
