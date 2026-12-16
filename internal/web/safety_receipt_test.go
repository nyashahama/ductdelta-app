package web

import (
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/nyashahama/ductdelta-app/internal/app"
	"github.com/nyashahama/ductdelta-app/internal/domain"
)

// A client can retry an old write before it reloads a visit. Older servers
// sometimes accepted an unsafe skip, then published the same direction.
func TestRetryPositionAfterHistoricalSafetyReport(t *testing.T) {
	s := app.DiagnosisSession{Status: domain.SessionActive, State: domain.State{Awaiting: &domain.Awaiting{CardSeq: 4, Kind: domain.StepAsk}}, Events: []domain.Event{
		{Kind: domain.EventSkip, Seq: 3, Payload: []byte(`{"v":1,"reason":"unsafe","for_card_seq":2}`)},
		{Kind: domain.EventStepCard, Seq: 4, Payload: []byte(`{"v":1,"for_seq":3,"step_number":2,"card":{"kind":"ask","title":"Repeated instruction"},"validation":{"evidence_reviewed":true}}`)},
	}}
	w := httptest.NewRecorder()
	if err := writePosition(w, app.DiagnosisChange{StoredSession: s}); err != nil {
		t.Fatal(err)
	}
	if strings.Contains(w.Body.String(), "Repeated instruction") || !strings.Contains(w.Body.String(), `"technician_stopped":true`) {
		t.Fatalf("replay exposed disputed check: %s", w.Body.String())
	}
}
