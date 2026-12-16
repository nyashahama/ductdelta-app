package llm

import (
	"context"
	"encoding/json"

	"github.com/nyashahama/ductdelta-app/internal/domain"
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

type StepIdentity struct {
	TenantID domain.TenantID
	UserID   domain.UserID
}

type TurnRequest struct {
	Identity       StepIdentity
	System         string
	Messages       []TurnMessage
	ToolsEnabled   bool
	ReviewEvidence bool
	HighEffort     bool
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
	// Usage is populated only when the provider confirms final billing, even on refusal.
	Usage TurnUsage
}
