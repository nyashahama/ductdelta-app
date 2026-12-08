package store_test

import (
	"context"
	"encoding/json"
	"errors"
	"testing"

	"github.com/nyashahama/ductdelta-app/internal/auth"
	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/store"
	"github.com/nyashahama/ductdelta-app/internal/testkit"
)

func TestSessionLeaseFencesAWorkerAfterRecovery(t *testing.T) {
	pg := testkit.StartPostgres(t)
	ctx := t.Context()
	if err := store.MigrateUp(ctx, pg.OwnerDSN); err != nil {
		t.Fatal(err)
	}
	pool, err := store.OpenPool(ctx, pg.AppDSN, 0, 4)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	owner := connectOwner(t, ctx, pg.OwnerDSN)
	var principal auth.Principal
	var tenant, foreignTenant, user, otherUser, job, asset string
	for _, dst := range []*string{&tenant, &foreignTenant, &user, &otherUser, &job, &asset} {
		if err := owner.QueryRow(ctx, "select uuidv7()::text").Scan(dst); err != nil {
			t.Fatal(err)
		}
	}
	principal.TenantID, _ = domain.ParseTenantID(tenant)
	principal.UserID, _ = domain.ParseUserID(user)
	principal.Role = auth.Tech
	jobID, _ := domain.ParseJobID(job)
	runSQL(t, ctx, owner, "insert into tenants (id,name) values ($1,'First'),($2,'Second')", tenant, foreignTenant)
	runSQL(t, ctx, owner, "insert into users (id,tenant_id,email,name,role) values ($1,$2,'t@example.test','Tech','tech'),($3,$2,'o@example.test','Other','tech')", user, tenant, otherUser)
	var site string
	if err := owner.QueryRow(ctx, "insert into sites(id,tenant_id,name) values (uuidv7(),$1,'Synthetic site') returning id::text", tenant).Scan(&site); err != nil {
		t.Fatal(err)
	}
	runSQL(t, ctx, owner, "insert into assets (id,tenant_id,site_id,manufacturer_text,model_text) values ($1,$2,$3,'Synthetic','Demo')", asset, tenant, site)
	runSQL(t, ctx, owner, "insert into jobs (id,tenant_id,asset_id,assigned_to,created_by) values ($1,$2,$3,$4,$4)", job, tenant, asset, user)
	sessions := store.NewSessions(pool)
	sessionID, _ := domain.ParseSessionID("0190a000-0000-7000-8000-000000000001")
	eventID, _ := domain.ParseEventID("0190a000-0000-7000-8000-000000000003")
	input := store.StartSession{ID: sessionID, JobID: jobID, SymptomEventID: eventID, Symptom: "Synthetic fault", Source: "typed"}
	started, err := sessions.Start(ctx, principal, input)
	if err != nil || started.Lease == nil || started.Lease.ForSeq != 1 || !started.Created {
		t.Fatalf("start = %+v, %v", started, err)
	}
	replay, err := sessions.Start(ctx, principal, input)
	if err != nil || replay.Lease != nil || replay.Created {
		t.Fatalf("replay = %+v, %v", replay, err)
	}
	other := principal
	other.UserID, _ = domain.ParseUserID(otherUser)
	if _, err := sessions.Get(ctx, other, sessionID); !errors.Is(err, domain.ErrForbidden) {
		t.Fatalf("same-tenant nonowner read = %v", err)
	}
	other.TenantID, _ = domain.ParseTenantID(foreignTenant)
	if _, err := sessions.Get(ctx, other, sessionID); !errors.Is(err, domain.ErrNotFound) {
		t.Fatalf("foreign tenant read = %v", err)
	}
	hub, err := store.OpenNotifyHub(ctx, pg.AppDSN)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(hub.Close)
	notice, err := hub.Subscribe(ctx, sessionID)
	if err != nil {
		t.Fatal(err)
	}
	runSQL(t, ctx, owner, "update sessions set pending_step_lease_until=now() - interval '1 second' where id=$1", sessionID.String())
	recovered, err := sessions.Claim(ctx, principal.TenantID, sessionID)
	if err != nil || recovered == nil || recovered.AttemptID == started.Lease.AttemptID {
		t.Fatalf("claim = %+v, %v", recovered, err)
	}
	old := domain.StepCardPayload{PayloadVersion: domain.PayloadVersion{V: 1}, StepNumber: 1, Card: domain.StepCard{Kind: domain.StepAsk, Title: "Stale"}}
	good := old
	good.Card.Title = "Current"
	won, err := sessions.Publish(ctx, principal.TenantID, sessionID, *started.Lease, old)
	if err != nil || won {
		t.Fatalf("stale publication = %t, %v", won, err)
	}
	won, err = sessions.Publish(ctx, principal.TenantID, sessionID, *recovered, good)
	if err != nil || !won {
		t.Fatalf("current publication = %t, %v", won, err)
	}
	got, err := sessions.Get(ctx, principal, sessionID)
	if err != nil || got.State.StepNumber != 1 || len(got.Events) != 3 ||
		got.Events[1].Kind != domain.EventSupersededCard || got.Events[2].Kind != domain.EventStepCard {
		t.Fatalf("get = %+v, %v", got, err)
	}
	for _, want := range []string{"superseded", "card"} {
		select {
		case n := <-notice:
			var p struct{ Type string }
			if err := json.Unmarshal([]byte(n.Payload), &p); err != nil || p.Type != want {
				t.Fatalf("notice = %+v, %v", n, err)
			}
		case <-ctx.Done():
			t.Fatal(ctx.Err())
		}
	}
	response := domain.Event{ID: domain.EventID{0: 1, 6: 0x70, 8: 0x80}, Kind: domain.EventAnswer, Payload: json.RawMessage(`{"v":1,"for_card_seq":3,"text":"Synthetic answer"}`)}
	appended, err := sessions.Append(context.Background(), principal, sessionID, response)
	if err != nil || appended.Lease == nil || appended.Events[3].Seq != 4 || !appended.Created {
		t.Fatalf("append = %+v, %v", appended, err)
	}
	response.Payload = json.RawMessage(`{"for_card_seq":3,"text":"Synthetic answer","v":1}`)
	appended, err = sessions.Append(ctx, principal, sessionID, response)
	if err != nil || appended.Created || appended.Lease != nil || len(appended.Events) != 4 {
		t.Fatalf("append retry = %+v, %v", appended, err)
	}
	response.Payload = json.RawMessage(`{"v":1,"for_card_seq":3,"text":"Changed answer"}`)
	if _, err := sessions.Append(ctx, principal, sessionID, response); !errors.Is(err, domain.ErrIdempotencyMismatch) {
		t.Fatalf("changed duplicate = %v", err)
	}
}
