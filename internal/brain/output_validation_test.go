package brain

import (
	"encoding/json"
	"errors"
	"strings"
	"testing"

	"github.com/nyashahama/ductdelta-app/internal/domain"
)

func TestRejectMalformedOrUnsafeModelOutput(t *testing.T) {
	base := func() map[string]any {
		return map[string]any{"kind": "ask", "title": "Observation", "instruction": "Describe the display.", "safety": []string{}, "citations": []any{}, "hypotheses": []any{}}
	}
	for _, tc := range []struct {
		name   string
		change func(map[string]any)
		want   error
	}{
		{"missing required array", func(c map[string]any) { delete(c, "hypotheses") }, domain.ErrInvalidCard},
		{"unknown instruction field", func(c map[string]any) { c["unreviewed_action"] = "untrusted" }, domain.ErrInvalidCard},
		{"out of range probability", func(c map[string]any) { c["hypotheses"] = []any{map[string]any{"cause": "Wear", "likelihood": 1.5}} }, domain.ErrInvalidCard},
		{"missing expected value", func(c map[string]any) { c["kind"] = "test"; c["expected"] = map[string]any{"unit": "VAC"} }, domain.ErrInvalidCard},
		{"impossible expected value", func(c map[string]any) {
			c["kind"] = "test"
			c["expected"] = map[string]any{"unit": "percent", "value": 1e12}
		}, domain.ErrInvalidCard},
		{"oversized note", func(c map[string]any) { c["safety"] = []string{strings.Repeat("x", 401)} }, domain.ErrInvalidCard},
		{"untrusted command in choice", func(c map[string]any) { c["choices"] = []string{"Bypass safety control.", "Escalate"} }, domain.ErrProhibitedBypass},
		{"untrusted command in model safety note", func(c map[string]any) { c["safety"] = []string{"Bypass safety control."} }, domain.ErrProhibitedBypass},
		{"untrusted command in claim", func(c map[string]any) {
			c["citations"] = []any{map[string]any{"id": "synthetic", "source": "page", "claim": "Bypass safety control."}}
		}, domain.ErrProhibitedBypass},
	} {
		t.Run(tc.name, func(t *testing.T) {
			c := base()
			tc.change(c)
			wire, err := json.Marshal(c)
			if err != nil {
				t.Fatal(err)
			}
			_, err = validateOutput(wire, domain.ValidationContext{})
			if !errors.Is(err, tc.want) {
				t.Fatalf("accepted invalid model response, err=%v, want %v", err, tc.want)
			}
		})
	}
}
