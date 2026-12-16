package store_test

import (
	"encoding/json"
	"errors"
	"strings"
	"testing"

	"github.com/nyashahama/ductdelta-app/internal/app"
	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/store"
)

func TestPausedStepCannotBecomeAnAnswerOrAnAcceptedDiagnosis(t *testing.T) {
	for _, tc := range []struct {
		name string
		step domain.StepCardPayload
		kind domain.EventKind
		body string
	}{
		{"old lead option", domain.StepCardPayload{
			Validation: domain.CardValidation{Escalation: true, UnverifiedClaims: true},
			Card:       domain.StepCard{Kind: domain.StepAsk, Title: "Do not repeat", Choices: []string{"Escalate to lead", "Close without assistance"}},
		}, domain.EventAnswer, `{"v":1,"for_card_seq":2,"choice":"Escalate to lead"}`},
		{"old recommendation", domain.StepCardPayload{
			Card: domain.StepCard{Kind: domain.StepConclude, Title: "Do not repeat", Conclusion: &domain.Conclusion{Cause: "Unsupported", Action: "Fit EXAMPLE-10"}, Citations: []domain.Citation{{Source: domain.SourcePage, ID: "one", Verified: true, Claim: "unrelated"}}},
		}, domain.EventConclusionAccepted, `{"v":1,"card_seq":2}`},
	} {
		t.Run(tc.name, func(t *testing.T) {
			f := openFieldTest(t)
			ctx := t.Context()
			id, _ := domain.ParseSessionID("01999724-7596-7707-8a20-fd53f31d5d06")
			start, err := f.sessions.Start(ctx, f.tech, store.StartSession{ID: id, JobID: createFixJob(t, f), Symptom: "Fan stops", Source: "typed"})
			if err != nil || start.Lease == nil {
				t.Fatalf("start: %v", err)
			}
			tc.step.StepNumber = 1
			if won, err := f.sessions.Publish(ctx, f.tech.TenantID, id, *start.Lease, tc.step); err != nil || !won {
				t.Fatalf("publish: %v", err)
			}
			service := app.NewDiagnosis(f.sessions, nil, ctx, nil)
			session, err := service.Get(ctx, f.tech, id)
			if err != nil || len(session.Events) != 2 {
				t.Fatalf("get: %+v, %v", session, err)
			}
			replay, err := service.Replay(ctx, f.tech, id, 1)
			if err != nil || len(replay) != 1 {
				t.Fatalf("replay: %+v, %v", replay, err)
			}
			for _, event := range []domain.Event{session.Events[1], replay[0]} {
				var p domain.StepCardPayload
				if err := json.Unmarshal(event.Payload, &p); err != nil || event.Seq != 2 || p.ForSeq != 1 || p.StepNumber != 1 || !p.Validation.Escalation || len(p.Card.Choices) > 0 || strings.Contains(string(event.Payload), "Do not repeat") || p.Card.Conclusion != nil {
					t.Errorf("unsafe event sent to client: %s", event.Payload)
				}
			}
			original, err := f.sessions.Get(ctx, f.tech, id)
			if err != nil || !strings.Contains(string(original.Events[1].Payload), "Do not repeat") {
				t.Fatalf("historical event changed: %v", err)
			}
			eventID, _ := domain.ParseEventID("01999724-7596-7707-8a20-fd53f31d5d07")
			if _, err := f.sessions.Append(ctx, f.tech, id, domain.Event{ID: eventID, Kind: tc.kind, Payload: []byte(tc.body)}); !errors.Is(err, domain.ErrInvalidTransition) {
				t.Errorf("accepted legacy action %s: %v", tc.kind, err)
			}
			next, err := f.sessions.Append(ctx, f.tech, id, domain.Event{ID: eventID, Kind: domain.EventFeedback, Payload: []byte(`{"v":1,"for_card_seq":2,"reason":"other","request_alternative":true}`)})
			if err != nil || next.Lease == nil || len(next.Events) != 3 {
				t.Errorf("explicit request for another check failed: %v", err)
			}
		})
	}
}
