package brain

import (
	"context"
	_ "embed"
	"encoding/json"
	"errors"
	"maps"
	"slices"
	"strings"
	"time"

	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/llm"
	"github.com/nyashahama/ductdelta-app/internal/observe"
)

//go:embed prompts/system.md
var systemPrompt string

type Context struct {
	JobID            domain.JobID
	AssetID          domain.AssetID
	EquipmentModelID *domain.EquipmentModelID
	PromptContext    string
}

type ToolResult struct {
	Text      string
	ImageKeys []string
	Sources   map[domain.SourceRef]domain.SourceMeta
}

type Retrieval interface {
	Call(context.Context, domain.TenantID, Context, llm.ToolCall) (ToolResult, error)
}

type Input struct {
	Tenant       domain.TenantID
	StartedBy    domain.UserID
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
	SourceRefs  []domain.SourceRef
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
	ctx, cancel := context.WithTimeout(ctx, 2*time.Minute)
	defer cancel()

	state, err := domain.Reduce(input.Events)
	if err != nil {
		return Step{}, err
	}
	if state.StepNumber >= domain.MaxSessionSteps {
		observe.Safety("escalated")
		return Step{Card: domain.EscalationCard(nil)}, nil
	}
	req := llm.TurnRequest{
		Identity: llm.StepIdentity{TenantID: input.Tenant, UserID: input.StartedBy},
		System:   systemPrompt, Messages: conversation(input.Context, input.Events),
		HighEffort: state.StepNumber >= 4 || len(state.Hypotheses) > 0 && state.Hypotheses[0].Likelihood >= 0.7,
	}
	allowed := maps.Clone(input.KnownSources)
	var refs []domain.SourceRef
	if resolver, ok := e.retrieval.(interface {
		Known(context.Context, domain.TenantID, Context, []domain.SourceRef) (map[domain.SourceRef]domain.SourceMeta, error)
	}); ok {
		refs = priorSourceRefs(input.Events)
		if len(refs) > 0 {
			known, err := resolver.Known(ctx, input.Tenant, input.Context, refs)
			if err != nil {
				return Step{}, err
			}
			if allowed == nil {
				allowed = known
			} else {
				maps.Copy(allowed, known)
			}
		}
	}
	if allowed == nil {
		allowed = make(map[domain.SourceRef]domain.SourceMeta)
	}
	var result Step
	notify := func(stage string) {
		if input.Progress != nil {
			input.Progress(stage)
		}
	}
	attempt := func(request llm.TurnRequest) (llm.TurnResult, error) {
		if err := ctx.Err(); err != nil {
			return llm.TurnResult{}, err
		}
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
	retries := 0
	run := func(request llm.TurnRequest) (llm.TurnResult, error) {
		for {
			response, err := attempt(request)
			delay, transient := llm.StepRetryDelay(err)
			// The reservation callback must run again before another paid request.
			if !transient || retries == 2 || input.BeforeCall == nil {
				return response, err
			}
			delay = max(delay, 250*time.Millisecond<<retries)
			deadline, _ := ctx.Deadline()
			if delay >= time.Until(deadline) {
				return response, err
			}
			timer := time.NewTimer(delay)
			select {
			case <-ctx.Done():
				timer.Stop()
				return response, ctx.Err()
			case <-timer.C:
				retries++
			}
		}
	}
	notify("waiting")
	calls, images := 0, 0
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
			req.Messages = append(req.Messages, assistantTurn(response), e.useTools(ctx, input, response.Calls, allowed, &images))
			continue
		}

		validation := domain.ValidationContext{StepNumber: state.StepNumber + 1, AllowedSources: allowed}
		card, invalid := validateOutput(response.Output, validation)
		if invalid != nil {
			if errors.Is(invalid, domain.ErrProhibitedBypass) {
				observe.Safety("bypass_regenerated")
			}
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
		if !card.Escalation {
			review, err := reviewRequest(input, state, card.StepCard, allowed)
			if err != nil {
				return result, err
			}
			notify("writing")
			decision, err := run(review)
			if err != nil {
				return result, err
			}
			if llm.EvidenceAccepted(decision) {
				card.EvidenceReviewed = true
			} else {
				regenerated := card.Regenerated
				card = domain.InsufficientEvidence()
				card.Regenerated = regenerated
				observe.Safety("unverified_citation")
			}
		}
		if card.Escalation {
			observe.Safety("escalated")
		}
		result.Card = card
		sourceIDs := map[string]bool{}
		for ref := range allowed {
			sourceIDs[ref.ID] = true
		}
		result.SourcesSeen = slices.Sorted(maps.Keys(sourceIDs))
		result.SourceRefs = slices.SortedFunc(maps.Keys(allowed), func(a, b domain.SourceRef) int {
			if cmp := strings.Compare(string(a.Source), string(b.Source)); cmp != 0 {
				return cmp
			}
			return strings.Compare(a.ID, b.ID)
		})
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
	card, err := llm.DecodeStepOutput(output)
	if err != nil {
		return domain.ValidatedCard{}, err
	}
	validated, err := domain.ValidateCard(card, ctx)
	if err == nil {
		if validated.UnverifiedClaims {
			observe.Safety("unverified_citation")
		}
		if validated.SafetyAddedByServer {
			observe.Safety("safety_injected")
		}
		if card.Kind == domain.StepConclude && validated.Kind != domain.StepConclude {
			observe.Safety("conclude_downgraded")
		}
	}
	return validated, err
}

func (e *Engine) useTools(ctx context.Context, input Input, calls []llm.ToolCall, allowed map[domain.SourceRef]domain.SourceMeta, images *int) llm.TurnMessage {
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
				loaded := min(len(result.ImageKeys), 6-*images)
				response.ImageKeys = result.ImageKeys[:loaded]
				*images += loaded
				maps.Copy(allowed, result.Sources)
			}
		}
		message.Tools = append(message.Tools, response)
	}
	return message
}

func priorSourceRefs(events []domain.Event) []domain.SourceRef {
	var refs []domain.SourceRef
	for i := len(events) - 1; i >= 0; i-- {
		if events[i].Kind != domain.EventStepCard {
			continue
		}
		var payload domain.StepCardPayload
		if json.Unmarshal(events[i].Payload, &payload) != nil {
			break
		}
		refs = payload.SourceRefs
		if len(refs) == 0 {
			for _, citation := range payload.Card.Citations {
				if citation.Verified {
					refs = append(refs, domain.SourceRef{Source: citation.Source, ID: citation.ID})
				}
			}
		}
		break
	}
	return refs
}
