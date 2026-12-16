package store_test

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/nyashahama/ductdelta-app/internal/app"
	"github.com/nyashahama/ductdelta-app/internal/auth"
	"github.com/nyashahama/ductdelta-app/internal/brain"
	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/llm"
	"github.com/nyashahama/ductdelta-app/internal/store"
	"github.com/nyashahama/ductdelta-app/internal/testkit"
	"github.com/nyashahama/ductdelta-app/internal/web"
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
	secondJob := uuidText(t, ctx, owner)
	runSQL(t, ctx, owner, "insert into jobs (id,tenant_id,asset_id,assigned_to,created_by) values ($1,$2,$3,$4,$4)", secondJob, tenant, asset, user)
	secondID, _ := domain.ParseSessionID(uuidText(t, ctx, owner))
	secondJobID, _ := domain.ParseJobID(secondJob)
	second, err := sessions.Start(ctx, principal, store.StartSession{ID: secondID, JobID: secondJobID, Symptom: "Queued work", Source: "typed"})
	if err != nil || second.Lease == nil {
		t.Fatalf("second session = %+v %v", second, err)
	}
	if err := sessions.AdmitStep(ctx, principal.TenantID, sessionID, *started.Lease, 1); err != nil {
		t.Fatal(err)
	}
	if err := sessions.AdmitStep(ctx, principal.TenantID, secondID, *second.Lease, 1); !errors.Is(err, store.ErrTenantStepLimit) {
		t.Fatalf("competing tenant generation = %v", err)
	}
	if err := sessions.AdmitStep(ctx, principal.TenantID, sessionID, *started.Lease, 20); !errors.Is(err, store.ErrTenantStepLimit) {
		t.Fatalf("duplicate attempt admitted = %v", err)
	}
	if err := sessions.LeaveStep(ctx, principal.TenantID, sessionID, *started.Lease); err != nil {
		t.Fatal(err)
	}
	if err := sessions.AdmitStep(ctx, principal.TenantID, secondID, *second.Lease, 1); err != nil {
		t.Fatal(err)
	}
	if err := sessions.LeaveStep(ctx, principal.TenantID, secondID, *second.Lease); err != nil {
		t.Fatal(err)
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
	targets, err := sessions.SweepCandidates(ctx, false)
	if err != nil || len(targets) != 1 || targets[0].TenantID != principal.TenantID || targets[0].SessionID != sessionID {
		t.Fatalf("expired targets = %+v, %v", targets, err)
	}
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
	appended, err := sessions.Append(ctx, principal, sessionID, response)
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

	// Exercise the normal HTTP entry point and stand-alone stream recovery using
	// the same runtime identity, real notification hub, and generated card engine.
	webJob := uuidText(t, ctx, owner)
	webID := uuidText(t, ctx, owner)
	runSQL(t, ctx, owner, "insert into jobs (id,tenant_id,asset_id,assigned_to,created_by) values ($1,$2,$3,$4,$4)", webJob, tenant, asset, user)
	diagnosis := app.NewDiagnosis(sessions, brain.New(syntheticStepModel{}, nil), ctx, nil)
	mux := http.NewServeMux()
	web.RegisterSessions(mux, diagnosis, hub, func(*http.Request) (auth.Principal, error) { return principal, nil })
	server := httptest.NewServer(mux)
	t.Cleanup(server.Close)
	for _, tc := range []struct {
		unit string
		want int
	}{
		{uuidText(t, ctx, owner), http.StatusConflict},
		{"00000000-0000-0000-0000-000000000000", http.StatusBadRequest},
	} {
		out := httptest.NewRecorder()
		mux.ServeHTTP(out, httptest.NewRequest(http.MethodPost, "/v1/sessions", strings.NewReader(
			fmt.Sprintf(`{"id":%q,"job_id":%q,"expected_asset_id":%q,"symptom":"Synthetic HTTP fault"}`, webID, webJob, tc.unit))))
		if out.Code != tc.want {
			t.Fatalf("stale unit started a diagnosis: status=%d, want %d, body=%s", out.Code, tc.want, out.Body.String())
		}
	}
	post, err := server.Client().Post(server.URL+"/v1/sessions", "application/json",
		strings.NewReader(fmt.Sprintf(`{"id":%q,"job_id":%q,"symptom":"Synthetic HTTP fault"}`, webID, webJob)))
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = post.Body.Close() }()
	body := readResponse(t, post)
	if post.StatusCode != 201 || !strings.Contains(body, `"position":"pending"`) {
		t.Fatalf("start status=%d body=%s", post.StatusCode, body)
	}
	diagnosis.Wait()
	watchCard(t, server.URL+"/v1/sessions/"+webID+"/stream", "1", 2)

	// No request is running for the expired lease. Connecting after sequence 3
	// alone must restart the model and stream the recovered card.
	webSessionID, _ := domain.ParseSessionID(webID)
	queued, err := sessions.Append(ctx, principal, webSessionID, domain.Event{
		ID: domain.EventID{0: 2, 6: 0x70, 8: 0x80}, Kind: domain.EventAnswer,
		Payload: json.RawMessage(`{"v":1,"for_card_seq":2,"text":"confirmed"}`),
	})
	if err != nil || queued.Lease == nil {
		t.Fatalf("queued = %+v %v", queued, err)
	}
	runSQL(t, ctx, owner, "update sessions set pending_step_lease_until=now() - interval '1 second' where id=$1", webID)
	watchCard(t, server.URL+"/v1/sessions/"+webID+"/stream", "3", 4)
	diagnosis.Wait()
	runSQL(t, ctx, owner, "UPDATE tenants SET llm_daily_budget_usd=0.01 WHERE id=$1", tenant)
	if err := sessions.BrainBudget(ctx, principal.TenantID); !errors.Is(err, store.ErrBrainBudget) {
		t.Fatalf("stored usage budget = %v, want budget limit", err)
	}

	prior := uuidText(t, ctx, owner)
	runSQL(t, ctx, owner, `INSERT INTO jobs(id,tenant_id,asset_id,created_by,status,closed_at) VALUES($1,$2,$3,$4,'closed',now())`, prior, tenant, asset, user)
	runSQL(t, ctx, owner, `INSERT INTO fix_records (id,tenant_id,job_id,asset_id,symptom,root_cause,action,confirmed_by,editable_until,outcome,outcome_source)
	VALUES (uuidv7(),$1,$2,$3,'Indoor rattle','Fan bearing failure','Recorded inspection',$4,now(),'callback','labeller'),
	       (uuidv7(),$1,$2,$3,'Indoor rattle','Loose motor bracket','Recorded inspection',$4,now(),'held','lead')`, tenant, prior, asset, user)
	assetID, _ := domain.ParseAssetID(asset)
	fixes, err := sessions.BrainFixes(ctx, principal.TenantID, nil, assetID, "rattle")
	if err != nil || len(fixes) != 1 || fixes[0].Outcome != domain.OutcomeHeld {
		t.Fatalf("database-ranked fixes = %+v, %v", fixes, err)
	}
	held, err := sessions.BrainFixByIDsForUnit(ctx, principal.TenantID, nil, assetID, []domain.FixRecordID{fixes[0].ID})
	if err != nil || len(held) != 1 || held[0].Outcome != domain.OutcomeHeld {
		t.Fatalf("reload prior citation = %+v, %v", held, err)
	}
	fixes, err = sessions.BrainFixes(ctx, other.TenantID, nil, assetID, "rattle")
	if err != nil || len(fixes) != 0 {
		t.Fatalf("foreign tenant prior fixes = %+v, %v", fixes, err)
	}
	runSQL(t, ctx, owner, "UPDATE sessions SET last_activity_at=now()-interval '8 days' WHERE id=$1", webID)
	targets, err = sessions.SweepCandidates(ctx, true)
	if err != nil || len(targets) != 1 || targets[0].SessionID != webSessionID {
		t.Fatalf("idle candidates = %+v, %v", targets, err)
	}
	if err := sessions.AbandonIdle(ctx, principal.TenantID, webSessionID); err != nil {
		t.Fatal(err)
	}
	idle, err := sessions.Get(ctx, principal, webSessionID)
	if err != nil || idle.Status != domain.SessionAbandoned || idle.Pending || idle.Events[len(idle.Events)-1].Actor != domain.ActorSystem {
		t.Fatalf("idle abandonment = %+v, %v", idle, err)
	}

}

type syntheticStepModel struct{}

const acceptedEvidenceReview = `{"source_support":true,"observations_consistent":true,"action_supported":true,"parts_supported":true}`

func (syntheticStepModel) Turn(_ context.Context, req llm.TurnRequest) (llm.TurnResult, error) {
	if req.ReviewEvidence {
		return llm.TurnResult{Output: json.RawMessage(acceptedEvidenceReview), Usage: llm.TurnUsage{Model: "synthetic", InputTokens: 10, OutputTokens: 10, CostUSD: 0.01}}, nil
	}
	return llm.TurnResult{Output: json.RawMessage(`{"kind":"ask","title":"Synthetic card","instruction":"Record the symptom.","safety":[],"citations":[],"hypotheses":[]}`),
		Usage: llm.TurnUsage{Model: "synthetic", InputTokens: 20, OutputTokens: 15, CostUSD: 0.02}}, nil
}

func uuidText(t *testing.T, ctx context.Context, db interface {
	QueryRow(context.Context, string, ...any) pgx.Row
}) string {
	t.Helper()
	var id string
	if err := db.QueryRow(ctx, "SELECT uuidv7()::text").Scan(&id); err != nil {
		t.Fatal(err)
	}
	return id
}

func readResponse(t *testing.T, res *http.Response) string {
	t.Helper()
	defer func() { _ = res.Body.Close() }()
	data, err := io.ReadAll(res.Body)
	if err != nil {
		t.Fatal(err)
	}
	return string(data)
}

func watchCard(t *testing.T, url, cursor string, seq int) {
	t.Helper()
	ctx, cancel := context.WithTimeout(t.Context(), 6*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Last-Event-ID", cursor)
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = res.Body.Close() }()
	if res.StatusCode != 200 {
		t.Fatalf("stream response = %d, %s", res.StatusCode, readResponse(t, res))
	}
	body := bufio.NewScanner(res.Body)
	var id, event string
	for body.Scan() {
		line := body.Text()
		if strings.HasPrefix(line, "id: ") {
			id = line
		}
		if strings.HasPrefix(line, "event: ") {
			event = line
		}
		if strings.HasPrefix(line, "data: ") && event == "event: card" {
			if id != fmt.Sprintf("id: %d", seq) || !strings.Contains(line, `"title":"Synthetic card"`) {
				t.Fatalf("stream message = %s %s", id, line)
			}
			return
		}
	}
	t.Fatalf("card %d missing from stream: %v", seq, body.Err())
}

func TestOfflineCorrectionTargetsTheOriginalEvent(t *testing.T) {
	f := openFieldTest(t)
	ctx := t.Context()
	id := createFixJob(t, f)
	session, _ := domain.ParseSessionID("01999724-7596-7707-8a20-fd53f31d5d06")
	start, err := f.sessions.Start(ctx, f.tech, store.StartSession{ID: session, JobID: id, Symptom: "Rattle", Source: "typed"})
	if err != nil || start.Lease == nil {
		t.Fatalf("start: %v", err)
	}
	card := domain.StepCardPayload{PayloadVersion: domain.PayloadVersion{V: 1}, StepNumber: 1, Card: domain.StepCard{Kind: domain.StepAsk, Title: "Is the panel loose?"}}
	if won, err := f.sessions.Publish(ctx, f.tech.TenantID, session, *start.Lease, card); err != nil || !won {
		t.Fatalf("publish: %v", err)
	}
	add := func(rawID string, kind domain.EventKind, payload string) (store.SessionChange, error) {
		t.Helper()
		eid, err := domain.ParseEventID(rawID)
		if err != nil {
			t.Fatal(err)
		}
		return f.sessions.Append(ctx, f.tech, session, domain.Event{ID: eid, Kind: kind, Payload: json.RawMessage(payload)})
	}
	// A second device contributes a note before the recorded answer reaches the server.
	note := "01999724-7596-7707-8a20-fd53f31d5d07"
	answer := "01999724-7596-7707-8a20-fd53f31d5d08"
	change := "01999724-7596-7707-8a20-fd53f31d5d09"
	if _, err := add(note, domain.EventNote, `{"v":1,"text":"Additional observation"}`); err != nil {
		t.Fatal(err)
	}
	if _, err := add(answer, domain.EventAnswer, `{"v":1,"for_card_seq":2,"text":"No"}`); err != nil {
		t.Fatal(err)
	}
	correction := func(target string) string {
		return fmt.Sprintf(`{"v":1,"corrects_event_id":"%s","replacement":{"v":1,"for_card_seq":2,"text":"Yes"}}`, target)
	}
	for _, wrong := range []string{note, change} {
		if _, err := add(change, domain.EventCorrection, correction(wrong)); !errors.Is(err, domain.ErrInvalidTransition) {
			t.Fatalf("correction against a note or unknown event: %v", err)
		}
	}
	for i := range 2 {
		updated, err := add(change, domain.EventCorrection, correction(answer))
		if err != nil || updated.Created != (i == 0) || len(updated.Events) != 5 {
			t.Fatalf("correction attempt %d: %v", i, err)
		}
		var stored domain.CorrectionPayload
		if err := json.Unmarshal(updated.Events[4].Payload, &stored); err != nil || stored.CorrectsSeq != 4 {
			t.Fatalf("expected correction of event 4, got %s: %v", updated.Events[4].Payload, err)
		}
	}

	// Another device was editing the original answer while the first
	// correction was in flight. Do not let a stale retry overwrite it.
	next := "01999724-7596-7707-8a20-fd53f31d5d10"
	guarded := func(expected string) string {
		return fmt.Sprintf(`{"v":1,"corrects_seq":4,"expected_result_id":"%s","replacement":{"v":1,"for_card_seq":2,"text":"Checked twice"}}`, expected)
	}
	nextID, _ := domain.ParseEventID(next)
	request := domain.Event{ID: nextID, Kind: domain.EventCorrection, Payload: json.RawMessage(guarded(change))}
	if _, err := f.sessions.Append(ctx, f.lead, session, request); !errors.Is(err, domain.ErrForbidden) {
		t.Fatalf("non-owner edited a result: %v", err)
	}
	if _, err := f.sessions.Append(ctx, f.other, session, request); !errors.Is(err, domain.ErrNotFound) {
		t.Fatalf("foreign tenant edited a result: %v", err)
	}
	for _, stale := range []string{answer, note, next} {
		if _, err := add(next, domain.EventCorrection, guarded(stale)); !errors.Is(err, domain.ErrInvalidTransition) {
			t.Fatalf("stale result overwrote a correction: %v", err)
		}
	}
	current, err := add(next, domain.EventCorrection, guarded(change))
	if err != nil || !current.Created || len(current.Events) != 6 || current.State.EffectiveFindings()[0].Text != "Checked twice" {
		t.Fatalf("correction after review: events=%d, %v", len(current.Events), err)
	}
	// Offline clients may know only the event IDs. A second correction
	// depends on the first, while both still target the same original.
	final := "01999724-7596-7707-8a20-fd53f31d5d11"
	offline := func(expected string) string {
		return fmt.Sprintf(`{"v":1,"corrects_event_id":"%s","expected_result_id":"%s","replacement":{"v":1,"for_card_seq":2,"text":"Final"}}`, answer, expected)
	}
	if _, err := add(final, domain.EventCorrection, offline(change)); !errors.Is(err, domain.ErrInvalidTransition) {
		t.Fatalf("stale offline correction: %v", err)
	}
	if _, err := add(final, domain.EventCorrection, offline(next)); err != nil {
		t.Fatal(err)
	}
	replay, err := add(next, domain.EventCorrection, guarded(change))
	if err != nil || replay.Created || len(replay.Events) != 7 || replay.State.EffectiveFindings()[0].Text != "Final" {
		t.Fatalf("an accepted retry must leave the newer value intact: %v", err)
	}
	if _, err := add(next, domain.EventCorrection, guarded(answer)); !errors.Is(err, domain.ErrIdempotencyMismatch) {
		t.Fatalf("changed precondition on a retry: %v", err)
	}
}
