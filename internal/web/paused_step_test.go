package web

import (
	"strings"
	"testing"

	"github.com/nyashahama/ductdelta-app/internal/domain"
)

func TestWebPausedStepHasNoAnswerOrHiddenDirection(t *testing.T) {
	const raw = `{"v":1,"for_seq":3,"step_number":2,"card":{"kind":"ask","title":"Unsupported repair","instruction":"Use obsolete part","choices":["Escalate to lead","Continue troubleshooting"]},"validation":{"escalation":true,"unverified_claims":true}}`
	card, err := storedStepFrom(domain.Event{Kind: domain.EventStepCard, Seq: 4, Payload: []byte(raw)})
	if err != nil {
		t.Fatal(err)
	}
	var body strings.Builder
	if err := fieldCurrentCard(fieldSessionData{}, card).Render(t.Context(), &body); err != nil {
		t.Fatal(err)
	}
	html := body.String()
	for _, term := range []string{"Unsupported repair", "obsolete", "Escalate to lead", `value="answer"`, "Save result"} {
		if strings.Contains(html, term) {
			t.Errorf("paused step includes %q", term)
		}
	}
	for _, term := range []string{"/close", `name="alternative" value="yes"`, `name="for_card_seq" value="4"`} {
		if !strings.Contains(html, term) {
			t.Errorf("missing %q", term)
		}
	}
}

func TestWebConclusionBindsBothDecisionsToVisibleStep(t *testing.T) {
	card := storedStep{Seq: 6, StepCard: domain.StepCard{Kind: domain.StepConclude, Title: "Inspection", Instruction: "Review result", Safety: []string{"Stop first"}, Conclusion: &domain.Conclusion{Cause: "Fan belt", Action: "Inspect belt"}}, CardValidation: domain.CardValidation{EvidenceReviewed: true}}
	var body strings.Builder
	if err := fieldCurrentCard(fieldSessionData{}, card).Render(t.Context(), &body); err != nil {
		t.Fatal(err)
	}
	html := body.String()
	if !strings.Contains(html, "Fan belt") || strings.Count(html, `name="for_card_seq" value="6"`) != 3 || strings.Index(html, "Stop first") > strings.Index(html, "Review result") {
		t.Fatalf("review: %s", html)
	}
}

func TestWebSafetyReportOnProposedCause(t *testing.T) {
	card := storedStep{Seq: 5, StepCard: domain.StepCard{Kind: domain.StepConclude,
		Title: "Check", Conclusion: &domain.Conclusion{Cause: "Belt", Action: "Check the belt"}}}
	var html strings.Builder
	if err := fieldCurrentCard(fieldSessionData{}, card).Render(t.Context(), &html); err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{"Report a safety concern", `value="unsafe_suggestion"`, `name="for_card_seq" value="5"`, "Stop guided checks"} {
		if !strings.Contains(html.String(), want) {
			t.Errorf("missing %q", want)
		}
	}
}
