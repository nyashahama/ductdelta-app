package llm

import (
	"context"
	"encoding/json"
	"io"
	"math"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/anthropics/anthropic-sdk-go"
	"github.com/anthropics/anthropic-sdk-go/option"
	"github.com/nyashahama/ductdelta-app/internal/domain"
)

func TestDiagnosticCacheMarksTheLastDeliveredBlock(t *testing.T) {
	for _, tc := range []struct {
		name       string
		image      []byte
		wantBlocks int
	}{{"photo delivered", []byte("synthetic"), 4}, {"photo unavailable", nil, 3}} {
		t.Run(tc.name, func(t *testing.T) {
			model, err := NewAnthropicSteps("synthetic", func(context.Context, StepIdentity, string) (string, []byte, error) {
				return "image/png", tc.image, nil
			})
			if err != nil {
				t.Fatal(err)
			}
			req := TurnRequest{
				Identity: StepIdentity{TenantID: domain.TenantID{1}, UserID: domain.UserID{2}}, System: "policy", ToolsEnabled: true,
				Messages: []TurnMessage{
					{Role: "user", Text: "Frozen asset", Cached: true},
					{Role: "user", Text: "Symptom"},
					{Role: "user", Text: "Photo caption", ImageKeys: []string{"photo"}, Cached: true},
					{Role: "assistant", Text: "Previous card"},
					{Role: "user", Text: "Current answer"},
				},
			}
			params, err := model.params(t.Context(), req)
			if err != nil {
				t.Fatal(err)
			}
			wire, err := json.Marshal(params)
			if err != nil {
				t.Fatal(err)
			}
			type block struct {
				Type  string
				Text  string
				Cache *struct{ Type string } `json:"cache_control"`
			}
			var body struct {
				System   []block
				Messages []struct {
					Role    string
					Content []block
				}
			}
			if err := json.Unmarshal(wire, &body); err != nil {
				t.Fatal(err)
			}
			if len(body.System) != 1 || body.System[0].Cache == nil || len(body.Messages) != 3 || len(body.Messages[0].Content) != tc.wantBlocks {
				t.Fatalf("separate asset and ordered event blocks required: %+v", body)
			}
			prefix := body.Messages[0].Content
			if prefix[0].Text != "Frozen asset" || prefix[1].Text != "Symptom" || prefix[2].Text != "Photo caption" || (tc.image != nil && prefix[3].Type != "image") {
				t.Fatalf("user block order: %+v", prefix)
			}
			for i, b := range prefix {
				marked := b.Cache != nil && b.Cache.Type == "ephemeral"
				if marked != (i == 0 || i == len(prefix)-1) {
					t.Fatalf("wrong cache position: %+v", prefix)
				}
			}
			if body.Messages[1].Role != "assistant" || body.Messages[2].Role != "user" || body.Messages[1].Content[0].Cache != nil || body.Messages[2].Content[0].Cache != nil {
				t.Fatalf("unexpected cache marker in current response: %+v", body.Messages[1:])
			}
		})
	}
}

func TestDiagnosticRequestIsStructuredAndBoundsTools(t *testing.T) {
	model, err := NewAnthropicSteps("synthetic", nil)
	if err != nil {
		t.Fatal(err)
	}
	for _, enabled := range []bool{true, false} {
		params, err := model.params(t.Context(), TurnRequest{System: "policy", Messages: []TurnMessage{{Role: "user", Text: "symptom", Cached: true}}, ToolsEnabled: enabled, HighEffort: true})
		if err != nil {
			t.Fatal(err)
		}
		data, err := json.Marshal(params)
		if err != nil {
			t.Fatal(err)
		}
		var req struct {
			Model        string
			MaxTokens    int `json:"max_tokens"`
			Tools        []struct{ Name string }
			OutputConfig struct {
				Effort string
				Format struct{ Type string }
			} `json:"output_config"`
			ToolChoice struct{ Type string } `json:"tool_choice"`
			System     []struct {
				CacheControl map[string]any `json:"cache_control"`
			}
		}
		if err := json.Unmarshal(data, &req); err != nil {
			t.Fatal(err)
		}
		if req.Model != "claude-opus-5-5" || req.MaxTokens != 4096 || req.OutputConfig.Effort != "high" || req.OutputConfig.Format.Type != "json_schema" ||
			len(req.System) != 1 || req.System[0].CacheControl["type"] != "ephemeral" {
			t.Fatalf("request = %s", data)
		}
		if enabled && len(req.Tools) != 5 || !enabled && (len(req.Tools) != 0 || req.ToolChoice.Type != "none") {
			t.Fatalf("tools enabled %t: request = %s", enabled, data)
		}
	}
	if cost := diagnosticPrice(TurnUsage{InputTokens: 1000, OutputTokens: 500, CacheReadTokens: 2000, CacheWriteTokens: 2000}); math.Abs(cost-0.0244) > 1e-9 {
		t.Errorf("diagnostic cost = %g", cost)
	}
}

func TestAnthropicStepReadsAStreamingResponse(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost || r.URL.Path != "/v1/messages" {
			t.Errorf("unexpected SDK request %s %s", r.Method, r.URL.Path)
		}
		var request struct {
			Stream bool
			Model  string
		}
		if err := json.NewDecoder(r.Body).Decode(&request); err != nil || !request.Stream || request.Model != diagnosticModel {
			t.Errorf("SDK request = %+v, %v", request, err)
		}
		w.Header().Set("Content-Type", "text/event-stream")
		w.Header().Set("request-id", "synthetic-request")
		_, _ = io.WriteString(w, `event: message_start
data: {"type":"message_start","message":{"id":"msg_synthetic","type":"message","role":"assistant","model":"claude-opus-5-5","content":[],"stop_reason":null,"usage":{"input_tokens":20,"output_tokens":0,"cache_read_input_tokens":10}}}

event: content_block_start
data: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}

event: content_block_delta
data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"{\"kind\":\"ask\"}"}}

event: content_block_stop
data: {"type":"content_block_stop","index":0}

event: message_delta
data: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":8}}

event: message_stop
data: {"type":"message_stop"}

`)
	}))
	defer server.Close()
	model := AnthropicSteps{client: anthropic.NewClient(option.WithoutEnvironmentDefaults(), option.WithAPIKey("synthetic"), option.WithBaseURL(server.URL))}
	got, err := model.Turn(t.Context(), TurnRequest{System: "policy", Messages: []TurnMessage{{Role: "user", Text: "Describe the unit."}}})
	if err != nil || string(got.Output) != `{"kind":"ask"}` || got.Usage.RequestID != "synthetic-request" || got.Usage.InputTokens != 20 ||
		got.Usage.OutputTokens != 8 || got.Usage.CacheReadTokens != 10 || !json.Valid(got.AssistantJSON) {
		t.Fatalf("SDK response = %+v, %v", got, err)
	}
}

func TestInterruptedDiagnosticStreamKeepsAdmissionReserved(t *testing.T) {
	const start = "event: message_start\ndata: {\"type\":\"message_start\",\"message\":{\"id\":\"msg_synthetic\",\"type\":\"message\",\"role\":\"assistant\",\"model\":\"claude-opus-5-5\",\"content\":[],\"usage\":{\"input_tokens\":20,\"output_tokens\":1}}}\n\n"
	const delta = "event: message_delta\ndata: {\"type\":\"message_delta\",\"delta\":{\"stop_reason\":\"end_turn\"},\"usage\":{\"output_tokens\":8}}\n\n"
	const stop = "event: message_stop\ndata: {\"type\":\"message_stop\"}\n\n"
	for name, suffix := range map[string]string{
		"early EOF":           "",
		"missing stop":        delta,
		"missing usage":       stop,
		"missing token count": "event: message_delta\ndata: {\"type\":\"message_delta\",\"delta\":{\"stop_reason\":\"end_turn\"},\"usage\":{}}\n\n" + stop,
		"upstream error":      "event: error\ndata: {\"type\":\"error\",\"error\":{\"type\":\"overloaded_error\",\"message\":\"fixture\"}}\n\n",
	} {
		t.Run(name, func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				w.Header().Set("Content-Type", "text/event-stream")
				_, _ = io.WriteString(w, start+suffix)
			}))
			defer server.Close()
			model := AnthropicSteps{client: anthropic.NewClient(option.WithoutEnvironmentDefaults(), option.WithAPIKey("synthetic"), option.WithBaseURL(server.URL))}
			got, err := model.Turn(t.Context(), TurnRequest{System: "policy", Messages: []TurnMessage{{Role: "user", Text: "Synthetic observation"}}})
			if err == nil || got.Usage.Model != "" || len(got.Output) != 0 {
				t.Fatalf("incomplete stream returned billable usage or usable content: got %+v, error %v", got, err)
			}
		})
	}
}

func TestStepImageReceivesAuthenticatedScope(t *testing.T) {
	who := StepIdentity{TenantID: domain.TenantID{1}, UserID: domain.UserID{2}}
	var seen StepIdentity
	model, err := NewAnthropicSteps("synthetic", func(_ context.Context, id StepIdentity, key string) (string, []byte, error) {
		seen = id
		if key != "synthetic-photo" {
			t.Errorf("unexpected key %s", key)
		}
		return "image/png", []byte("fixture"), nil
	})
	if err != nil {
		t.Fatal(err)
	}
	request := TurnRequest{Identity: who, Messages: []TurnMessage{{Role: "user", Text: "Symptom", ImageKeys: []string{"synthetic-photo"}}}}
	params, err := model.params(t.Context(), request)
	if err != nil || seen != who || len(params.Messages[0].Content) != 2 {
		t.Fatalf("scoped image = %v %v", seen, err)
	}
	request.Identity = StepIdentity{}
	seen = StepIdentity{}
	params, err = model.params(t.Context(), request)
	if err != nil || seen != (StepIdentity{}) || len(params.Messages[0].Content) != 1 {
		t.Fatalf("unscoped image loaded = %v %v", seen, err)
	}
}
