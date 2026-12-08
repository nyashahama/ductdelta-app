package llm

import (
	"context"
	"encoding/json"
)

type StepModel interface {
	Turn(context.Context, TurnRequest) (TurnResult, error)
}

type ToolCall struct {
	ID    string
	Name  string
	Input json.RawMessage
}

type ToolResponse struct {
	ID        string
	Text      string
	Error     bool
	ImageKeys []string
}

type TurnMessage struct {
	Role          string
	Text          string
	ImageKeys     []string
	Cached        bool
	AssistantJSON json.RawMessage
	Calls         []ToolCall
	Tools         []ToolResponse
}

type TurnRequest struct {
	System       string
	Messages     []TurnMessage
	ToolsEnabled bool
	HighEffort   bool
}

type TurnUsage struct {
	Model            string
	InputTokens      int
	OutputTokens     int
	CacheReadTokens  int
	CacheWriteTokens int
	CostUSD          float64
	LatencyMS        int
	StopReason       string
	RequestID        string
}

type TurnResult struct {
	Output        json.RawMessage
	AssistantJSON json.RawMessage
	Calls         []ToolCall
	Usage         TurnUsage
}
