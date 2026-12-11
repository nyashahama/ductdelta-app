package llm

import (
	"context"
	"fmt"
	"strings"
	"time"

	anthropic "github.com/anthropics/anthropic-sdk-go"
)

// ManualBatchMaximumUSD includes Anthropic's batch discount.
const ManualBatchMaximumUSD = manualMaximumUSD / 2

type ManualBatchPrompt struct {
	Purpose     string         `json:"purpose"`
	Instruction string         `json:"instruction"`
	Text        string         `json:"text"`
	Schema      map[string]any `json:"schema"`
}

type DispatchManualBatchCall func(context.Context, ManualBatchPrompt) (string, error)

type ManualBatchRequest struct {
	CustomID string
	Prompt   ManualBatchPrompt
	PNG      []byte
}
type ManualBatchResult struct {
	CustomID string
	Output   string
	Failure  string
	Unbilled bool
	Usage    *TurnUsage
}

// SubmitManualBatch makes a single POST. The caller must persist the IDs and
// handle an ambiguous response before considering any further submission.
func (a *ManualAnalyzer) SubmitManualBatch(ctx context.Context, items []ManualBatchRequest) (string, error) {
	req := anthropic.MessageBatchNewParams{Requests: make([]anthropic.MessageBatchNewParamsRequest, 0, len(items))}
	for _, item := range items {
		req.Requests = append(req.Requests, anthropic.MessageBatchNewParamsRequest{
			CustomID: item.CustomID,
			Params: anthropic.MessageBatchNewParamsRequestParams{
				Model: manualModel, MaxTokens: manualMaxOutputTokens,
				System:       []anthropic.TextBlockParam{{Text: item.Prompt.Instruction}},
				Messages:     []anthropic.MessageParam{anthropic.NewUserMessage(manualContent(item.Prompt.Text, item.PNG)...)},
				OutputConfig: anthropic.OutputConfigParam{Format: anthropic.JSONOutputFormatParam{Schema: item.Prompt.Schema}},
			},
		})
	}
	batch, err := a.client.Messages.Batches.New(ctx, req)
	if err != nil {
		return "", err
	}
	if !strings.HasPrefix(batch.ID, "msgbatch_") {
		return "", fmt.Errorf("Anthropic returned an invalid batch ID")
	}
	return batch.ID, nil
}

// ManualBatchCandidates returns recently completed batches with the expected
// size. A candidate still needs exact custom-ID matching before association.
func (a *ManualAnalyzer) ManualBatchCandidates(ctx context.Context, earliest time.Time, size int) ([]string, error) {
	pages := a.client.Messages.Batches.ListAutoPaging(ctx, anthropic.MessageBatchListParams{Limit: anthropic.Int(25)})
	var ids []string
	for pages.Next() {
		batch := pages.Current()
		// The API returns newest batches first.
		if batch.CreatedAt.Before(earliest) {
			break
		}
		c := batch.RequestCounts
		if batch.ProcessingStatus == anthropic.MessageBatchProcessingStatusEnded &&
			c.Succeeded+c.Errored+c.Canceled+c.Expired == int64(size) {
			ids = append(ids, batch.ID)
		}
	}
	return ids, pages.Err()
}

func (a *ManualAnalyzer) PollManualBatch(ctx context.Context, id string) ([]ManualBatchResult, bool, error) {
	batch, err := a.client.Messages.Batches.Get(ctx, id, anthropic.MessageBatchGetParams{})
	if err != nil {
		return nil, false, err
	}
	if batch.ProcessingStatus != anthropic.MessageBatchProcessingStatusEnded {
		return nil, false, nil
	}
	stream := a.client.Messages.Batches.ResultsStreaming(ctx, id, anthropic.MessageBatchResultsParams{})
	defer func() { _ = stream.Close() }()
	var results []ManualBatchResult
	for stream.Next() {
		item := stream.Current()
		result := ManualBatchResult{CustomID: item.CustomID}
		switch item.Result.Type {
		case "succeeded":
			msg := item.Result.Message
			usage := msg.Usage
			result.Usage = &TurnUsage{Model: string(msg.Model), StopReason: string(msg.StopReason), RequestID: msg.ID,
				InputTokens: int(usage.InputTokens), OutputTokens: int(usage.OutputTokens), CacheReadTokens: int(usage.CacheReadInputTokens),
				CacheWriteTokens: int(usage.CacheCreationInputTokens), CostUSD: manualUsagePrice(usage) / 2}
			var err error
			result.Output, err = manualMessageText(msg)
			if err != nil {
				result.Failure = "The batch returned an invalid manual response."
			}
		case "errored", "canceled", "expired":
			result.Failure = "Anthropic did not complete the manual request."
			result.Unbilled = true
		default:
			return nil, false, fmt.Errorf("Anthropic returned an unknown manual batch result")
		}
		results = append(results, result)
	}
	return results, true, stream.Err()
}
