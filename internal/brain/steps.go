package brain

import (
	"context"
	_ "embed"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"slices"
	"strings"

	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/llm"
)

//go:embed prompts/system.md
var systemPrompt string

type Context struct {
	JobID            domain.JobID
	AssetID          domain.AssetID
	EquipmentModelID *domain.EquipmentModelID
	Nameplate        string
	UnitSystem       domain.UnitSystem
}

type ToolResult struct {
	Text    string
	Sources map[domain.SourceRef]domain.SourceMeta
}

type Retrieval interface {
	Call(context.Context, domain.TenantID, Context, llm.ToolCall) (ToolResult, error)
}

type Input struct {
	Tenant       domain.TenantID
	Context      Context
	Events       []domain.Event
	KnownSources map[domain.SourceRef]domain.SourceMeta
	Progress     func(stage string)
	BeforeCall   func(context.Context) error
	// RecordCall records cost and returns its persisted ID before the next call.
	RecordCall func(context.Context, llm.TurnUsage) (string, error)
}

type Step struct {
	Card        domain.ValidatedCard
	SourcesSeen []string
	LLMCallIDs  []string
}

type Engine struct {
	model     llm.StepModel
	retrieval Retrieval
}

func New(model llm.StepModel, retrieval Retrieval) *Engine {
	return &Engine{model: model, retrieval: retrieval}
}

var ErrToolLimit = errors.New("diagnostic tool limit exceeded")

const maxRounds = 6
const maxToolCalls = 12

var progressStage = map[string]string{
	"lookup_fault_code":  "looking_up_fault_code",
	"search_manual":      "searching_manual",
	"read_pages":         "reading_pages",
	"search_prior_fixes": "checking_prior_fixes",
	"asset_history":      "checking_asset_history",
}

func (e *Engine) NextStep(ctx context.Context, input Input) (Step, error) {
	state, err := domain.Reduce(input.Events)
	if err != nil {
		return Step{}, err
	}
	if state.StepNumber >= domain.MaxSessionSteps {
		return Step{Card: domain.EscalationCard(nil)}, nil
	}
	req := llm.TurnRequest{
		System: systemPrompt, Messages: conversation(input.Context, input.Events),
		HighEffort: state.StepNumber >= 4 || len(state.Hypotheses) > 0 && state.Hypotheses[0].Likelihood >= 0.7,
	}
	allowed := maps.Clone(input.KnownSources)
	if allowed == nil {
		allowed = make(map[domain.SourceRef]domain.SourceMeta)
	}
	var result Step
	notify := func(stage string) {
		if input.Progress != nil {
			input.Progress(stage)
		}
	}
	run := func(request llm.TurnRequest) (llm.TurnResult, error) {
		if input.BeforeCall != nil {
			if err := input.BeforeCall(ctx); err != nil {
				return llm.TurnResult{}, err
			}
		}
		response, err := e.model.Turn(ctx, request)
		if input.RecordCall != nil && response.Usage.Model != "" {
			id, recordErr := input.RecordCall(ctx, response.Usage)
			if recordErr != nil {
				return response, recordErr
			}
			result.LLMCallIDs = append(result.LLMCallIDs, id)
		}
		return response, err
	}
	notify("waiting")
	calls := 0
	for round := 0; round < maxRounds; round++ {
		req.ToolsEnabled = round < maxRounds-1 && calls < maxToolCalls
		if !req.ToolsEnabled {
			notify("writing")
		}
		response, err := run(req)
		if err != nil {
			return result, err
		}
		if len(response.Calls) > 0 {
			if !req.ToolsEnabled || calls+len(response.Calls) > maxToolCalls {
				return result, ErrToolLimit
			}
			calls += len(response.Calls)
			req.Messages = append(req.Messages, assistantTurn(response), e.useTools(ctx, input, response.Calls, allowed))
			continue
		}

		validation := domain.ValidationContext{StepNumber: state.StepNumber + 1, AllowedSources: allowed}
		card, invalid := validateOutput(response.Output, validation)
		if invalid != nil {
			req.ToolsEnabled = false
			req.Messages = append(req.Messages, assistantTurn(response), llm.TurnMessage{
				Role: "user", Text: "Regenerate the card. The previous draft failed validation: " + invalid.Error() +
					". Omit any instruction to bypass safety controls.",
			})
			notify("writing")
			retry, err := run(req)
			if err != nil {
				return result, err
			}
			card, invalid = validateOutput(retry.Output, validation)
			if len(retry.Calls) > 0 {
				invalid = ErrToolLimit
			}
			if invalid != nil {
				card = domain.EscalationCard(invalid)
			}
			card.Regenerated = true
		}
		result.Card = card
		sourceIDs := map[string]bool{}
		for ref := range allowed {
			sourceIDs[ref.ID] = true
		}
		result.SourcesSeen = slices.Sorted(maps.Keys(sourceIDs))
		return result, nil
	}
	return result, ErrToolLimit
}

func assistantTurn(turn llm.TurnResult) llm.TurnMessage {
	text := string(turn.Output)
	if text == "" && len(turn.Calls) == 0 {
		text = "The draft output was empty."
	}
	return llm.TurnMessage{Role: "assistant", Text: text, AssistantJSON: turn.AssistantJSON, Calls: turn.Calls}
}

func validateOutput(output json.RawMessage, ctx domain.ValidationContext) (domain.ValidatedCard, error) {
	var card domain.StepCard
	if err := json.Unmarshal(output, &card); err != nil {
		return domain.ValidatedCard{}, fmt.Errorf("%w: response was not a step card object", domain.ErrInvalidCard)
	}
	return domain.ValidateCard(card, ctx)
}

func (e *Engine) useTools(ctx context.Context, input Input, calls []llm.ToolCall, allowed map[domain.SourceRef]domain.SourceMeta) llm.TurnMessage {
	message := llm.TurnMessage{Role: "user"}
	for _, call := range calls {
		response := llm.ToolResponse{ID: call.ID, Text: "Search unavailable.", Error: true}
		if stage, ok := progressStage[call.Name]; ok && e.retrieval != nil {
			if input.Progress != nil {
				input.Progress(stage)
			}
			result, err := e.retrieval.Call(ctx, input.Tenant, input.Context, call)
			if err == nil {
				response.Text, response.Error = result.Text, false
				maps.Copy(allowed, result.Sources)
			}
		}
		message.Tools = append(message.Tools, response)
	}
	return message
}

func addMessage(messages []llm.TurnMessage, next llm.TurnMessage) []llm.TurnMessage {
	if len(messages) > 0 && next.Role == "user" && messages[len(messages)-1].Role == "user" {
		last := &messages[len(messages)-1]
		last.Text = strings.TrimSpace(last.Text + "\n\n" + next.Text)
		last.ImageKeys = append(last.ImageKeys, next.ImageKeys...)
		return messages
	}
	return append(messages, next)
}
