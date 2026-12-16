package store_test

import (
	"errors"
	"testing"

	"github.com/nyashahama/ductdelta-app/internal/app"
	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/store"
)

func TestLeadRequestSerializesSimultaneousDecisions(t *testing.T) {
	ctx := t.Context()
	f := openFieldTest(t)
	id, _ := domain.ParseSessionID(uuidText(t, ctx, f.owner))
	if _, err := f.sessions.Start(ctx, f.tech, store.StartSession{ID: id, JobID: createFixJob(t, f), Symptom: "Fan stops", Source: "typed"}); err != nil {
		t.Fatal(err)
	}
	service := app.NewDiagnosis(f.sessions, nil, ctx, nil)
	request := func() domain.LeadQuestion {
		t.Helper()
		key, _ := domain.ParseLeadRequestID(uuidText(t, ctx, f.owner))
		return domain.LeadQuestion{ID: key, RecipientID: f.lead.UserID, Question: "Which reading?"}
	}
	race := func(a, b func() error, conflict error) {
		t.Helper()
		start := make(chan struct{})
		done := make(chan error, 2)
		for _, action := range []func() error{a, b} {
			go func() { <-start; done <- action() }()
		}
		close(start)
		x, y := <-done, <-done
		if y == nil {
			x, y = y, x
		}
		if x != nil || !errors.Is(y, conflict) {
			t.Fatalf("results %v, %v; want exactly one success and %v", x, y, conflict)
		}
	}
	for range 5 {
		first, second := request(), request()
		send := func(q domain.LeadQuestion) func() error {
			return func() error { _, _, err := service.AskLead(ctx, f.tech, id, q, ""); return err }
		}
		race(send(first), send(second), domain.ErrConflict)
		inbox, err := service.LeadInbox(ctx, f.lead, 0)
		if err != nil || len(inbox) != 1 {
			t.Fatalf("lead inbox: %+v %v", inbox, err)
		}
		key := inbox[0].ID
		race(func() error { _, err := service.CancelHelp(ctx, f.tech, id, key, ""); return err },
			func() error {
				_, err := service.RespondToHelp(ctx, f.lead, key, domain.LeadResponse{Action: domain.ReplyToHelp, Reply: "Read the display."}, "")
				return err
			},
			domain.ErrInvalidTransition)
		state, err := service.VisitHelp(ctx, f.tech, id)
		if err != nil || len(state.Requests) == 0 || state.Requests[0].Pending() {
			t.Fatalf("missing final decision: %+v %v", state, err)
		}
	}
	final := request()
	if _, _, err := service.AskLead(ctx, f.tech, id, final, ""); err != nil {
		t.Fatal(err)
	}
	abandonID, _ := domain.ParseEventID(uuidText(t, ctx, f.owner))
	done := make(chan error, 1)
	go func() {
		_, err := service.RespondToHelp(ctx, f.lead, final.ID, domain.LeadResponse{Action: domain.ReplyToHelp, Reply: "Check the display."}, "")
		done <- err
	}()
	_, closeErr := f.sessions.Append(ctx, f.tech, id, domain.Event{ID: abandonID, Kind: domain.EventAbandoned, Payload: []byte(`{"v":1,"reason":"other"}`)})
	replyErr := <-done
	if closeErr != nil || replyErr != nil && !errors.Is(replyErr, domain.ErrInvalidTransition) {
		t.Fatalf("abandon and reply: %v, %v", closeErr, replyErr)
	}
	state, err := service.VisitHelp(ctx, f.tech, id)
	want := domain.HelpAnswered
	if replyErr != nil {
		want = domain.HelpEnded
	}
	if err != nil || state.Active || state.Requests[0].Status != want {
		t.Fatalf("closed visit: %+v, %v", state, err)
	}
}
