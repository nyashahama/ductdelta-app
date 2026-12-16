package web

import (
	"strings"
	"testing"

	"github.com/nyashahama/ductdelta-app/internal/domain"
)

func TestFieldHelpEntryDoesNotSubmitAnAnswer(t *testing.T) {
	id, _ := domain.ParseSessionID("01999724-7596-7707-8a20-fd53f31d5d21")
	data := fieldSessionData{ID: id, State: domain.State{Status: domain.SessionActive}}
	var body strings.Builder
	if err := fieldDiagnosisPage(data).Render(t.Context(), &body); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(body.String(), `href="/app/sessions/`+id.String()+`/help"`) || !strings.Contains(body.String(), "Ask a lead") {
		t.Fatalf("No explicit help action on an unavailable step: %s", body.String())
	}
}

func TestLeadReviewKeepsTheTechniciansActionsSeparate(t *testing.T) {
	visit := fieldSessionData{State: domain.State{Status: domain.SessionActive, Symptom: &domain.Symptom{Text: "Fan stopped"}}}
	q := domain.LeadRequest{RequesterName: "Alex", Status: domain.HelpSent}
	var body strings.Builder
	if err := leadQuestion(q, visit, "", "").Render(t.Context(), &body); err != nil {
		t.Fatal(err)
	}
	for _, term := range []string{"Acknowledge request", "Send reply", "Fan stopped", "Diagnosis history"} {
		if !strings.Contains(body.String(), term) {
			t.Errorf("missing %q", term)
		}
	}
	for _, term := range []string{"Confirm fix", "Save result", "Correct this result", "Abandon diagnosis"} {
		if strings.Contains(body.String(), term) {
			t.Errorf("technician action shown to lead: %q", term)
		}
	}
	body.Reset()
	q.Status = domain.HelpEnded
	if err := leadQuestion(q, visit, "Unsent note", "Request changed").Render(t.Context(), &body); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(body.String(), "Unsent note") || strings.Contains(body.String(), "<form") {
		t.Errorf("lost unsent note: %s", body.String())
	}
}
