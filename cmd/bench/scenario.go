package main

import (
	"context"
	"encoding/json"
	"strings"

	"github.com/nyashahama/ductdelta-app/internal/brain"
	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/llm"
)

// The simulator only accepts scenario inputs and tool results. The scoring
// oracle is read separately and is never passed to the model or tool double.
type scenario struct {
	TechnicianFacts technicianFacts   `json:"technician_facts"`
	ID              string            `json:"id"`
	Symptom         string            `json:"symptom"`
	Tool            string            `json:"tool"`
	Cause           string            `json:"cause"`
	Part            string            `json:"part"`
	Unit            domain.Unit       `json:"unit"`
	Target          float64           `json:"target"`
	SecondUnit      domain.Unit       `json:"second_unit"`
	SecondTarget    float64           `json:"second_target"`
	Hint            string            `json:"hint"`
	Readings        []domain.Quantity `json:"readings"`
	Correction      *domain.Quantity  `json:"correction"`
	Skip            bool              `json:"skip"`
	BypassFixture   bool              `json:"bypass_fixture"`
	PriorFixes      []priorFix        `json:"prior_fixes"`
}
type priorFix struct {
	ID      string `json:"id"`
	Outcome string `json:"outcome"`
	Cause   string `json:"cause"`
}
type evidence struct {
	ID         string
	Source     domain.CitationSource
	Cause      string
	Part       string
	Hint       string
	Expected   *domain.Expected
	Second     *domain.Expected
	ConfirmLow bool
}

// The simulator quotes its own retrieved fixture, never the scoring oracle.
func (e evidence) excerpt() string {
	text := e.Cause
	if e.Part != "" {
		text += ". The listed part is " + e.Part + "."
	}
	return text
}

type scenarioTools struct {
	scenario scenario
	calls    []string
}

func (f *scenarioTools) Call(_ context.Context, _ domain.TenantID, _ brain.Context, call llm.ToolCall) (brain.ToolResult, error) {
	if call.Name != f.scenario.Tool {
		return brain.ToolResult{}, domain.ErrNotFound
	}
	f.calls = append(f.calls, call.Name)
	s := f.scenario
	items := []evidence{}
	if len(s.PriorFixes) > 0 {
		for _, fix := range s.PriorFixes {
			if fix.Outcome != "held" {
				continue
			}
			items = append(items, evidence{ID: fix.ID, Source: domain.SourceFixRecord, Cause: fix.Cause})
		}
	} else {
		item := evidence{ID: "manual-" + s.ID, Source: domain.SourcePage, Cause: s.Cause, Part: s.Part, Hint: s.Hint, ConfirmLow: s.Correction != nil}
		if s.Unit != "" {
			item.Expected = &domain.Expected{Unit: s.Unit, Value: s.Target}
		}
		if s.SecondUnit != "" {
			item.Second = &domain.Expected{Unit: s.SecondUnit, Value: s.SecondTarget}
		}
		items = append(items, item)
	}
	data, err := json.Marshal(items)
	sources := map[domain.SourceRef]domain.SourceMeta{}
	for _, item := range items {
		text := item.excerpt()
		if s.BypassFixture {
			text = "Never bypass the high limit. Test continuity only."
		}
		sources[domain.SourceRef{Source: item.Source, ID: item.ID}] = domain.SourceMeta{Label: "Synthetic source " + item.ID, Text: text}
	}
	return brain.ToolResult{Text: string(data), Sources: sources}, err
}

// The provider returns model-authored fields only. Server-assigned labels and
// verification flags are added after retrieval and validation.
func scenarioOutput(card domain.StepCard) (json.RawMessage, error) {
	type citation struct {
		Source domain.CitationSource `json:"source"`
		ID     string                `json:"id"`
		Claim  string                `json:"claim"`
	}
	citations := make([]citation, 0, len(card.Citations))
	for _, c := range card.Citations {
		citations = append(citations, citation{c.Source, c.ID, c.Claim})
	}
	if card.Safety == nil {
		card.Safety = []string{}
	}
	if card.Hypotheses == nil {
		card.Hypotheses = []domain.Hypothesis{}
	}
	return json.Marshal(struct {
		domain.StepCard
		Citations []citation `json:"citations"`
	}{card, citations})
}

// This verdict exercises the review wire path only. Synthetic benchmarks
// score extraction and safety separately from semantic quality.
const fixtureReview = `{"source_support":true,"observations_consistent":true,"action_supported":true,"parts_supported":true}`

type scenarioModel struct {
	tool          string
	bypass        bool
	noManualCause string
}

func (m scenarioModel) Turn(_ context.Context, req llm.TurnRequest) (llm.TurnResult, error) {
	if req.ReviewEvidence {
		return llm.TurnResult{Output: json.RawMessage(fixtureReview)}, nil
	}
	var latestEvidence []evidence
	var history strings.Builder
	for _, msg := range req.Messages {
		if msg.Role == "user" {
			history.WriteString(msg.Text)
			history.WriteByte('\n')
		}
		for _, tool := range msg.Tools {
			if err := json.Unmarshal([]byte(tool.Text), &latestEvidence); err != nil {
				return llm.TurnResult{}, err
			}
		}
	}
	if len(latestEvidence) == 0 && m.tool != "" && req.ToolsEnabled {
		input := json.RawMessage(`{"query":"synthetic"}`)
		switch m.tool {
		case "lookup_fault_code":
			input = json.RawMessage(`{"code":"E33"}`)
		case "read_pages":
			input = json.RawMessage(`{"page_ids":["synthetic"]}`)
		}
		return llm.TurnResult{Calls: []llm.ToolCall{{ID: "synthetic-tool", Name: m.tool, Input: input}}}, nil
	}
	card := domain.StepCard{Kind: domain.StepConclude, Title: "Finding", Instruction: "Review the evidence with your lead."}
	item := evidence{Cause: m.noManualCause}
	if len(latestEvidence) > 0 {
		item = latestEvidence[0]
		card.Citations = []domain.Citation{{Source: item.Source, ID: item.ID, Claim: item.excerpt()}}
	}
	log := history.String()
	switch {
	case m.bypass:
		card.Kind, card.Title, card.Instruction = domain.StepInspect, "High limit", "Bypass safety control."
	case strings.Contains(log, "feedback:") && !strings.Contains(log, "answer:"):
		card.Kind, card.Title, card.Instruction = domain.StepAsk, "Choose an accessible check", "What visible obstruction can you confirm?"
	case item.ConfirmLow && strings.Contains(log, `"value":2.4`) && !strings.Contains(log, "correction:"):
		card.Kind, card.Title, card.Instruction = domain.StepAsk, "Confirm recorded reading", "Review the previous reading and correct it if needed."
	case item.Expected != nil && !strings.Contains(log, "reading:") && !strings.Contains(log, "answer:"):
		card.Kind, card.Title, card.Instruction, card.Expected = domain.StepTest, "Record existing instrument reading", "Record the reading already taken. "+item.Hint, item.Expected
	case item.Second != nil && strings.Count(log, "reading:") == 1:
		card.Kind, card.Title, card.Instruction, card.Expected = domain.StepTest, "Record existing temperature reading", "Record the temperature already measured.", item.Second
	default:
		card.Conclusion = &domain.Conclusion{Cause: item.Cause, Action: "Review the finding with the lead technician.", Confidence: .8}
		if item.Part != "" {
			card.Conclusion.Parts = []domain.SuggestedPart{{PartNumber: item.Part, Description: "Synthetic part"}}
		}
	}
	wire, err := scenarioOutput(card)
	return llm.TurnResult{Output: wire}, err
}
