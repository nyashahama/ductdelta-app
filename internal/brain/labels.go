package brain

import (
	"context"
	"strings"
	"unicode/utf8"

	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/llm"
)

type CallbackClassifier struct{ model llm.CallbackModel }

func NewCallbackClassifier(model llm.CallbackModel) *CallbackClassifier {
	return &CallbackClassifier{model: model}
}

func (c *CallbackClassifier) Classify(ctx context.Context, input llm.CallbackInput) (llm.CallbackDecision, llm.TurnUsage, error) {
	if c == nil || c.model == nil {
		return llm.CallbackDecision{}, llm.TurnUsage{}, domain.ErrDegraded
	}
	result, usage, err := c.model.ClassifyCallback(ctx, input)
	if err != nil {
		return llm.CallbackDecision{}, usage, err
	}
	result.Rationale = strings.TrimSpace(result.Rationale)
	if result.Rationale == "" || !utf8.ValidString(result.Rationale) || utf8.RuneCountInString(result.Rationale) > 1000 || strings.ContainsRune(result.Rationale, 0) {
		return llm.CallbackDecision{}, usage, domain.ErrValidation
	}
	return result, usage, nil
}
