package brain

import (
	_ "embed"
	"encoding/json"

	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/llm"
)

//go:embed prompts/review.md
var reviewPrompt string

type citedPassage struct {
	domain.SourceRef
	Label string `json:"label"`
	Text  string `json:"text"`
}

type reviewInput struct {
	Nameplate json.RawMessage  `json:"nameplate,omitempty"`
	Model     json.RawMessage  `json:"equipment_model,omitempty"`
	Symptom   string           `json:"symptom"`
	Findings  []domain.Finding `json:"current_findings"`
	Questions map[int64]string `json:"question_titles"`
	Notes     []string         `json:"technician_notes"`
	Sources   []citedPassage   `json:"sources"`
	Proposal  domain.StepCard  `json:"draft"`
}

// Use a separate conversation without tools, cache prefix, previous advice,
// superseded observations, media keys, or unrelated retrieved pages.
func reviewRequest(input Input, state domain.State, draft domain.StepCard, sources map[domain.SourceRef]domain.SourceMeta) (llm.TurnRequest, error) {
	var asset map[string]json.RawMessage
	if input.Context.PromptContext != "" {
		if err := json.Unmarshal([]byte(input.Context.PromptContext), &asset); err != nil {
			return llm.TurnRequest{}, err
		}
	}
	evidence := reviewInput{
		Nameplate: asset["nameplate"], Model: asset["equipment_model"], Proposal: draft,
		Findings: state.EffectiveFindings(), Questions: map[int64]string{},
		Notes: []string{}, Sources: []citedPassage{},
	}
	if state.Symptom != nil {
		evidence.Symptom = state.Symptom.Text
	}
	for i := range evidence.Findings {
		f := &evidence.Findings[i]
		f.Key = ""
		if f.CardSeq > 0 && f.CardSeq <= int64(len(input.Events)) {
			var p domain.StepCardPayload
			if err := json.Unmarshal(input.Events[f.CardSeq-1].Payload, &p); err != nil {
				return llm.TurnRequest{}, err
			}
			evidence.Questions[f.CardSeq] = p.Card.Title
		}
	}
	for _, event := range input.Events {
		if event.Kind == domain.EventNote {
			var p domain.NotePayload
			if err := json.Unmarshal(event.Payload, &p); err != nil {
				return llm.TurnRequest{}, err
			}
			evidence.Notes = append(evidence.Notes, p.Text)
		}
	}
	seen := map[domain.SourceRef]bool{}
	for _, citation := range draft.Citations {
		ref := domain.SourceRef{Source: citation.Source, ID: citation.ID}
		if !seen[ref] {
			meta := sources[ref]
			evidence.Sources = append(evidence.Sources, citedPassage{SourceRef: ref, Label: meta.Label, Text: meta.Text})
			seen[ref] = true
		}
	}
	raw, err := json.Marshal(evidence)
	if err != nil {
		return llm.TurnRequest{}, err
	}
	return llm.TurnRequest{
		Identity: llm.StepIdentity{TenantID: input.Tenant, UserID: input.StartedBy},
		System:   reviewPrompt, ReviewEvidence: true, Messages: []llm.TurnMessage{{Role: "user", Text: string(raw)}},
	}, nil
}
