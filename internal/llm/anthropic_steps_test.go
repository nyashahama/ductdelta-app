package llm

import (
	"encoding/json"
	"math"
	"testing"
)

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
