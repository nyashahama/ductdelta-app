package store_test

import (
	"encoding/json"
	"errors"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/nyashahama/ductdelta-app/internal/app"
	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/store"
)

func TestTechnicianSafetyReportStopsAutomation(t *testing.T) {
	for _, tc := range []struct {
		name              string
		kind              domain.EventKind
		body              string
		conclude, pending bool
	}{
		{"declined check", domain.EventSkip, `{"v":1,"for_card_seq":2,"reason":"unsafe"}`, false, false},
		{"feedback during generation", domain.EventFeedback, `{"v":1,"for_card_seq":2,"reason":"unsafe_suggestion","request_alternative":true}`, false, true},
		{"unsafe proposal", domain.EventFeedback, `{"v":1,"for_card_seq":2,"reason":"unsafe_suggestion","request_alternative":false}`, true, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			f := openFieldTest(t)
			ctx := t.Context()
			service := app.NewDiagnosis(f.sessions, nil, ctx, nil)
			id := domain.SessionID(uuid.Must(uuid.NewV7()))
			start, err := f.sessions.Start(ctx, f.tech, store.StartSession{ID: id, JobID: createFixJob(t, f), Symptom: "Fan stops", Source: "typed"})
			if err != nil || start.Lease == nil {
				t.Fatalf("start: %v", err)
			}
			step := domain.StepCardPayload{StepNumber: 1, Card: domain.StepCard{Kind: domain.StepAsk, Title: "Original direction", Instruction: "Read display"}, Validation: domain.CardValidation{EvidenceReviewed: true}}
			if tc.conclude {
				step.Card.Kind = domain.StepConclude
				step.Card.Citations = []domain.Citation{{Source: domain.SourcePage, ID: "one", Verified: true}}
				step.Card.Conclusion = &domain.Conclusion{Cause: "Questionable cause", Action: "Original direction"}
			}
			if won, err := f.sessions.Publish(ctx, f.tech.TenantID, id, *start.Lease, step); err != nil || !won {
				t.Fatalf("publish: %v", err)
			}
			newEvent := func(kind domain.EventKind, body string) domain.Event {
				return domain.Event{ID: domain.EventID(uuid.Must(uuid.NewV7())), Kind: kind, Payload: json.RawMessage(body)}
			}
			var running *domain.StepLease
			if tc.pending {
				prior, err := f.sessions.Append(ctx, f.tech, id, newEvent(domain.EventAnswer, `{"v":1,"for_card_seq":2,"text":"Blank"}`))
				if err != nil || prior.Lease == nil {
					t.Fatalf("started alternate: %v", err)
				}
				running = prior.Lease
			}
			report := newEvent(tc.kind, tc.body)
			saved, err := service.Append(ctx, f.tech, id, report)
			if err != nil || saved.Event == nil || saved.Event.ID != report.ID || saved.Lease != nil || saved.Pending || saved.Status != domain.SessionActive || saved.State.Conclusion != nil || saved.State.Awaiting == nil || saved.State.Awaiting.CardSeq != saved.Event.Seq+1 {
				t.Fatalf("report must return its own receipt and a durable stop without dispatch: pending=%v status=%s awaiting=%+v err=%v", saved.Pending, saved.Status, saved.State.Awaiting, err)
			}
			stopSeq := saved.State.Awaiting.CardSeq
			retry, err := service.Append(ctx, f.tech, id, report)
			if err != nil || retry.Created || int64(len(retry.Events)) != stopSeq {
				t.Fatalf("retry: %d events %v", len(retry.Events), err)
			}
			if running != nil {
				step.StepNumber++
				if won, err := f.sessions.Publish(ctx, f.tech.TenantID, id, *running, step); err != nil || won {
					t.Fatalf("late reply escaped stop: %t %v", won, err)
				}
				corrected, err := f.sessions.Append(ctx, f.tech, id, newEvent(domain.EventCorrection, `{"v":1,"corrects_seq":3,"replacement":{"v":1,"for_card_seq":2,"text":"Dim"}}`))
				if err != nil || corrected.Pending || corrected.State.Awaiting == nil || corrected.State.Awaiting.CardSeq != stopSeq {
					t.Fatalf("correction lost stop: %v", err)
				}
			}
			for _, e := range []domain.Event{
				newEvent(domain.EventFeedback, `{"v":1,"for_card_seq":2,"reason":"other","request_alternative":true}`),
				newEvent(domain.EventAnswer, `{"v":1,"for_card_seq":2,"text":"Stale"}`),
				newEvent(domain.EventConclusionAccepted, `{"v":1,"card_seq":2}`),
				newEvent(domain.EventResumed, `{"v":1}`),
			} {
				if _, err := f.sessions.Append(ctx, f.tech, id, e); !errors.Is(err, domain.ErrInvalidTransition) {
					t.Errorf("allowed %s: %v", e.Kind, err)
				}
			}
			if result, err := service.Append(ctx, f.tech, id, newEvent(domain.EventNote, `{"v":1,"text":"Contacting lead"}`)); err != nil || result.Pending {
				t.Fatalf("note: %v", err)
			}
			session, err := service.Get(ctx, f.tech, id)
			if err != nil {
				t.Fatal(err)
			}
			if !session.FollowUpAvailable {
				t.Error("safety stop lost the assigned job's follow-up")
			}
			replay, err := service.Replay(ctx, f.tech, id, saved.Event.Seq)
			if err != nil || len(replay) == 0 || replay[0].Seq != stopSeq {
				t.Fatalf("cursor replay: %v", err)
			}
			for _, events := range [][]domain.Event{session.Events, replay} {
				for _, event := range events {
					if event.Kind != domain.EventStepCard && event.Kind != domain.EventSupersededCard {
						continue
					}
					var p domain.StepCardPayload
					if err := json.Unmarshal(event.Payload, &p); err != nil || strings.Contains(string(event.Payload), "Original direction") || !p.Validation.Escalation || p.Validation.UnverifiedClaims || p.Card.Title != "Safety concern reported" {
						t.Errorf("field replay seq %d: %s", event.Seq, event.Payload)
					}
				}
			}
			original, err := f.sessions.Get(ctx, f.tech, id)
			if err != nil || !strings.Contains(string(original.Events[1].Payload), "Original direction") {
				t.Fatal("lost audit evidence")
			}
			if _, err := service.Append(ctx, f.tech, id, newEvent(domain.EventAbandoned, `{"v":1,"reason":"escalated"}`)); err != nil {
				t.Fatal(err)
			}
			job, err := f.app.JobDetail(ctx, f.tech, start.JobID)
			if err != nil {
				t.Fatal(err)
			}
			rows, err := f.app.Jobs(ctx, f.tech, domain.JobFilter{Limit: 10, Details: true})
			if err != nil || len(rows) != 1 || rows[0].Details == nil {
				t.Fatalf("workday: %v", err)
			}
			for _, links := range []domain.JobLinks{job.JobLinks, *rows[0].Details} {
				wire, err := json.Marshal(links.EndedDiagnoses)
				if err != nil || len(links.EndedDiagnoses) != 1 || links.EndedDiagnoses[0].ID != id ||
					!strings.Contains(string(wire), `"safety_reported":true`) || strings.Contains(string(wire), "Original direction") {
					t.Fatalf("ended visit must keep a safety flag without repeating instructions: %s, %v", wire, err)
				}
			}
		})
	}
}
