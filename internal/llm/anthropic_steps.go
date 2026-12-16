package llm

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"

	"github.com/anthropics/anthropic-sdk-go"
	"github.com/anthropics/anthropic-sdk-go/option"
)

// StepImage reads an already authorized object reference from the blob provider.
type StepImage func(context.Context, StepIdentity, string) (mediaType string, data []byte, err error)

type AnthropicSteps struct {
	client      anthropic.Client
	image       StepImage
	idleTimeout time.Duration
}

const diagnosticModel = "claude-opus-5-5"
const diagnosticIdleTimeout = 30 * time.Second

var errStepStreamIdle = errors.New("diagnostic stream made no progress")
var errStepRefusal = errors.New("diagnostic provider refused the request")

// StepCallMaximumUSD bounds a 1M-token input charged at the 5-minute cache
// creation rate, plus 4,096 output tokens at the Opus rate.
const StepCallMaximumUSD = 5.081920

func NewAnthropicSteps(apiKey string, image StepImage) (*AnthropicSteps, error) {
	return NewAnthropicStepsAt("", apiKey, image)
}

// NewAnthropicStepsAt points the streaming adapter at an explicit origin when provided.
func NewAnthropicStepsAt(endpoint, apiKey string, image StepImage) (*AnthropicSteps, error) {
	if strings.TrimSpace(apiKey) == "" {
		return nil, errors.New("diagnostic model API key is required")
	}
	httpClient := *http.DefaultClient
	httpClient.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	options := []option.RequestOption{option.WithoutEnvironmentDefaults(), option.WithAPIKey(apiKey), option.WithMaxRetries(0), option.WithHTTPClient(&httpClient)}
	if endpoint != "" {
		options = append(options, option.WithBaseURL(endpoint))
	}
	client := anthropic.NewClient(options...)
	return &AnthropicSteps{client: client, image: image}, nil
}

func (a *AnthropicSteps) Turn(ctx context.Context, req TurnRequest) (TurnResult, error) {
	params, err := a.params(ctx, req)
	if err != nil {
		return TurnResult{}, err
	}
	start := time.Now()
	idle := a.idleTimeout
	if idle <= 0 {
		idle = diagnosticIdleTimeout
	}
	streamCtx, cancel := context.WithCancelCause(ctx)
	defer cancel(nil)
	timer := time.AfterFunc(idle, func() { cancel(errStepStreamIdle) })
	defer timer.Stop()

	var res *http.Response
	var message anthropic.Message
	stream := a.client.Messages.NewStreaming(streamCtx, params, option.WithMaxRetries(0), option.WithResponseInto(&res))
	defer func() { _ = stream.Close() }()
	// The SDK accepts redirects as streams when the HTTP client stops at them.
	if res != nil && res.StatusCode >= 300 {
		if err := ctx.Err(); err != nil {
			return TurnResult{}, err
		}
		err := stream.Err()
		if err == nil {
			err = fmt.Errorf("diagnostic provider returned HTTP %d", res.StatusCode)
		}
		return TurnResult{}, classifyStepStatus(err, res.StatusCode, "", res.Header)
	}
	var inputUsage, finalUsage, stopped bool
	for !stopped && stream.Next() {
		event := stream.Current()
		if err := message.Accumulate(event); err != nil {
			return TurnResult{}, err
		}
		if stepStreamProgress(event) {
			timer.Reset(idle)
		}
		switch event.Type {
		case "message_start":
			inputUsage = event.Message.Usage.JSON.InputTokens.Valid()
		case "message_delta":
			inputUsage = inputUsage || event.Usage.JSON.InputTokens.Valid()
			finalUsage = event.Usage.JSON.OutputTokens.Valid() && event.Delta.StopReason != ""
		case "message_stop":
			stopped = true
		}
	}
	if !stopped {
		if message.StopReason == "refusal" {
			return TurnResult{}, errStepRefusal
		}
		err := context.Cause(streamCtx)
		if err == nil {
			err = stream.Err()
		}
		if err == nil {
			err = fmt.Errorf("incomplete diagnostic stream: %w", io.ErrUnexpectedEOF)
		}
		return TurnResult{}, classifyStepTransport(err)
	}
	// Only confirmed usage can release the maximum-cost database reservation.
	if !inputUsage || !finalUsage || message.Model == "" {
		return TurnResult{}, errors.New("diagnostic stream ended without confirmed usage")
	}
	result := TurnResult{Usage: TurnUsage{
		Model: string(message.Model), InputTokens: int(message.Usage.InputTokens), OutputTokens: int(message.Usage.OutputTokens),
		CacheReadTokens: int(message.Usage.CacheReadInputTokens), CacheWriteTokens: int(message.Usage.CacheCreationInputTokens),
		LatencyMS: int(time.Since(start).Milliseconds()), StopReason: string(message.StopReason),
	}}
	if res != nil {
		result.Usage.RequestID = res.Header.Get("request-id")
	}
	result.Usage.CostUSD = diagnosticPrice(result.Usage)
	if message.StopReason == "refusal" {
		return result, errStepRefusal
	}
	var output strings.Builder
	for _, block := range message.Content {
		switch block.Type {
		case "text":
			output.WriteString(block.Text)
		case "tool_use":
			result.Calls = append(result.Calls, ToolCall{ID: block.ID, Name: block.Name, Input: block.Input})
		}
	}
	result.Output = json.RawMessage(output.String())
	result.AssistantJSON, err = json.Marshal(message.ToParam())
	return result, err
}

// The SDK skips pings. Only content or a terminal message delta extends a request.
func stepStreamProgress(event anthropic.MessageStreamEventUnion) bool {
	switch event.Type {
	case "content_block_start":
		return event.ContentBlock.Type != ""
	case "content_block_delta":
		d := event.Delta
		return d.Text != "" || d.Thinking != "" || d.PartialJSON != "" || d.Signature != "" || d.JSON.Citation.Valid()
	case "message_delta":
		return event.Delta.StopReason != ""
	default:
		return false
	}
}

// Prices per million tokens for Opus 5.5 global standard requests, using the
// provider's five-minute cache. See the Claude Platform pricing documentation.
func diagnosticPrice(usage TurnUsage) float64 {
	return (float64(usage.InputTokens)*4 + float64(usage.OutputTokens)*20 +
		float64(usage.CacheWriteTokens)*5 + float64(usage.CacheReadTokens)*0.20) / 1_000_000
}

func (a *AnthropicSteps) params(ctx context.Context, req TurnRequest) (anthropic.MessageNewParams, error) {
	params := anthropic.MessageNewParams{
		Model: diagnosticModel, MaxTokens: 4096,
		System:   []anthropic.TextBlockParam{{Text: req.System, CacheControl: anthropic.NewCacheControlEphemeralParam()}},
		Thinking: anthropic.ThinkingConfigParamUnion{OfAdaptive: &anthropic.ThinkingConfigAdaptiveParam{}},
		OutputConfig: anthropic.OutputConfigParam{Effort: anthropic.OutputConfigEffortMedium,
			Format: anthropic.JSONOutputFormatParam{Schema: stepSchema()}},
	}
	if req.HighEffort {
		params.OutputConfig.Effort = anthropic.OutputConfigEffortHigh
	}
	if req.ReviewEvidence {
		params.OutputConfig.Format.Schema = evidenceSchema()
		params.System = []anthropic.TextBlockParam{{Text: req.System}}
	} else if req.ToolsEnabled {
		params.Tools = diagnosticTools()
	} else {
		params.ToolChoice = anthropic.ToolChoiceUnionParam{OfNone: &anthropic.ToolChoiceNoneParam{}}
	}
	for _, msg := range req.Messages {
		if len(msg.AssistantJSON) > 0 {
			var signed anthropic.MessageParam
			if err := json.Unmarshal(msg.AssistantJSON, &signed); err != nil {
				return params, err
			}
			params.Messages = append(params.Messages, signed)
			continue
		}
		blocks := []anthropic.ContentBlockParamUnion{}
		for _, tool := range msg.Tools {
			response := anthropic.NewToolResultBlock(tool.ID, tool.Text, tool.Error)
			for _, key := range tool.ImageKeys {
				if img := a.imageBlock(ctx, req.Identity, key); img.OfImage != nil {
					response.OfToolResult.Content = append(response.OfToolResult.Content, anthropic.ToolResultBlockParamContentUnion{OfImage: img.OfImage})
				}
			}
			blocks = append(blocks, response)
		}
		if msg.Text != "" {
			blocks = append(blocks, anthropic.NewTextBlock(msg.Text))
		}
		for _, key := range msg.ImageKeys {
			if block := a.imageBlock(ctx, req.Identity, key); block.OfImage != nil {
				blocks = append(blocks, block)
			}
		}
		for _, call := range msg.Calls {
			blocks = append(blocks, anthropic.NewToolUseBlock(call.ID, call.Input, call.Name))
		}
		if len(blocks) == 0 {
			continue
		}
		if msg.Cached {
			last := &blocks[len(blocks)-1]
			switch {
			case last.OfText != nil:
				last.OfText.CacheControl = anthropic.NewCacheControlEphemeralParam()
			case last.OfImage != nil:
				last.OfImage.CacheControl = anthropic.NewCacheControlEphemeralParam()
			}
		}
		// Combine adjacent technician events without moving a photo past a later note.
		if i := len(params.Messages) - 1; msg.Role == "user" && i >= 0 && params.Messages[i].Role == anthropic.MessageParamRoleUser {
			params.Messages[i].Content = append(params.Messages[i].Content, blocks...)
			continue
		}
		params.Messages = append(params.Messages, anthropic.MessageParam{Role: anthropic.MessageParamRole(msg.Role), Content: blocks})
	}
	return params, nil
}

func (a *AnthropicSteps) imageBlock(ctx context.Context, identity StepIdentity, key string) anthropic.ContentBlockParamUnion {
	if a.image != nil && !identity.TenantID.IsZero() && !identity.UserID.IsZero() {
		media, data, err := a.image(ctx, identity, key)
		if err == nil && len(data) > 0 && len(data) <= 3_750_000 {
			switch media {
			case "image/png", "image/jpeg", "image/webp", "image/gif":
				return anthropic.NewImageBlockBase64(media, base64.StdEncoding.EncodeToString(data))
			}
		}
	}
	return anthropic.ContentBlockParamUnion{}
}

func object(properties map[string]any, required ...string) map[string]any {
	schema := map[string]any{"type": "object", "additionalProperties": false, "properties": properties}
	if len(required) > 0 {
		schema["required"] = required
	}
	return schema
}
func array(items any) map[string]any { return map[string]any{"type": "array", "items": items} }
func stringEnum(values ...string) map[string]any {
	return map[string]any{"type": "string", "enum": values}
}

func stepSchema() map[string]any {
	text := map[string]any{"type": "string"}
	number := map[string]any{"type": "number"}
	expected := object(map[string]any{"value": number, "unit": stringEnum("VAC", "VDC", "A", "ohm", "uF", "psig", "kPa", "inWC", "Pa", "degF", "degC", "RPM", "percent", "Hz"), "tolerance": number}, "value", "unit")
	conclusion := object(map[string]any{"cause": text, "action": text, "confidence": number, "parts": array(object(map[string]any{"part_number": text, "description": text}, "part_number", "description"))}, "cause", "action", "confidence")
	citation := object(map[string]any{"source": stringEnum("page", "fix_record"), "id": text, "claim": text}, "source", "id", "claim")
	hypothesis := object(map[string]any{"cause": text, "likelihood": number}, "cause", "likelihood")
	return object(map[string]any{
		"kind": stringEnum("test", "inspect", "ask", "conclude"), "title": text, "instruction": text,
		"expected": expected, "choices": array(text), "safety": array(text),
		"citations": array(citation), "hypotheses": array(hypothesis), "conclusion": conclusion,
	}, "kind", "title", "instruction", "safety", "citations", "hypotheses")
}

func diagnosticTools() []anthropic.ToolUnionParam {
	text := map[string]any{"type": "string"}
	makeTool := func(name, description string, props map[string]any, required ...string) anthropic.ToolUnionParam {
		return anthropic.ToolUnionParam{OfTool: &anthropic.ToolParam{Name: name, Description: anthropic.String(description),
			InputSchema: anthropic.ToolInputSchemaParam{Properties: props, Required: required, ExtraFields: map[string]any{"additionalProperties": false}}}}
	}
	return []anthropic.ToolUnionParam{
		makeTool("lookup_fault_code", "Find an exact equipment fault code.", map[string]any{"code": text}, "code"),
		makeTool("search_manual", "Find relevant manual pages for this unit.", map[string]any{"query": text, "kinds": array(stringEnum("fault_table", "wiring", "parts", "procedure", "spec", "other"))}, "query"),
		makeTool("read_pages", "Retrieve up to four manual pages by ID.", map[string]any{"page_ids": array(text), "include_images": map[string]any{"type": "boolean"}}, "page_ids"),
		makeTool("search_prior_fixes", "Find relevant fixes for the same equipment model.", map[string]any{"query": text}, "query"),
		makeTool("asset_history", "Read recent service history for this unit.", map[string]any{}),
	}
}
