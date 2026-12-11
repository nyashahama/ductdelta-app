package brain

import (
	"context"
	"errors"
	"testing"

	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/llm"
)

type callbackModel func(context.Context, llm.CallbackInput) (llm.CallbackDecision, llm.TurnUsage, error)

func (m callbackModel) ClassifyCallback(ctx context.Context, in llm.CallbackInput) (llm.CallbackDecision, llm.TurnUsage, error) {
	return m(ctx, in)
}

func TestCallbackLabellerValidatesRationale(t *testing.T) {
	for _, reason := range []string{"", "\u0000", "The later job addressed the same reported fault."} {
		model := callbackModel(func(context.Context, llm.CallbackInput) (llm.CallbackDecision, llm.TurnUsage, error) {
			return llm.CallbackDecision{Related: true, Rationale: reason}, llm.TurnUsage{Model: "synthetic"}, nil
		})
		result, usage, err := NewCallbackClassifier(model).Classify(t.Context(), llm.CallbackInput{DaysAfter: 10})
		if reason == "" || reason == "\u0000" {
			if !errors.Is(err, domain.ErrValidation) {
				t.Errorf("rationale %q produced %+v %v", reason, result, err)
			}
		} else if err != nil || !result.Related || result.Rationale != reason {
			t.Errorf("valid rationale produced %+v %v", result, err)
		}
		if usage.Model != "synthetic" {
			t.Errorf("usage lost on %q: %+v", reason, usage)
		}
	}
}
