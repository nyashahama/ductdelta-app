package llm

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/anthropics/anthropic-sdk-go"
	"github.com/anthropics/anthropic-sdk-go/option"
)

func TestFieldModelReadsNameplateAndRetainsUsageOnInvalidOutput(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var request struct {
			Model        string `json:"model"`
			OutputConfig struct {
				Effort string          `json:"effort"`
				Format json.RawMessage `json:"format"`
			} `json:"output_config"`
		}
		if err := json.NewDecoder(r.Body).Decode(&request); err != nil {
			t.Error(err)
		}
		if r.URL.Path != "/v1/messages" || len(request.OutputConfig.Format) == 0 {
			t.Errorf("missing structured field request at %s", r.URL.Path)
		}
		var output string
		switch request.Model {
		case "claude-opus-5-5":
			if request.OutputConfig.Effort != "low" {
				t.Errorf("nameplate effort = %q", request.OutputConfig.Effort)
			}
			output = `{"manufacturer":{"value":"Trane","confidence":0.97},"model":{"value":"YSC","confidence":0.88},"serial":{"value":null,"confidence":0},"refrigerant":{"value":null,"confidence":0},"voltage":{"value":null,"confidence":0}}`
		case "claude-haiku-5-5":
			output = `{"extra":"reject this"}`
		default:
			t.Errorf("unexpected model %q", request.Model)
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"id": "msg_synthetic", "type": "message", "role": "assistant", "model": request.Model,
			"stop_reason": "end_turn", "usage": map[string]int{"input_tokens": 100, "output_tokens": 20},
			"content": []map[string]string{{"type": "text", "text": output}},
		})
	}))
	defer server.Close()
	model := &AnthropicSteps{client: anthropic.NewClient(option.WithoutEnvironmentDefaults(), option.WithHTTPClient(server.Client()),
		option.WithBaseURL(server.URL), option.WithAPIKey("synthetic"), option.WithMaxRetries(0))}
	plate, usage, err := model.IdentifyNameplate(t.Context(), "image/jpeg", []byte("synthetic image"))
	if err != nil || plate.Manufacturer.Value == nil || *plate.Manufacturer.Value != "Trane" || plate.Serial.Value != nil || usage.CostUSD <= 0 {
		t.Fatalf("identify = %+v, %+v, %v", plate, usage, err)
	}
	if used, err := model.fieldStructured(t.Context(), manualModel, "Synthetic question", anthropic.NewTextBlock("Synthetic input"), object(map[string]any{}), &struct{}{}); err == nil || used.CostUSD <= 0 {
		t.Fatalf("response with unknown field = %+v, %v", used, err)
	}
}
