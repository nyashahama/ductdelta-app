package store_test

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"slices"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/nyashahama/ductdelta-app/internal/app"
	"github.com/nyashahama/ductdelta-app/internal/auth"
	"github.com/nyashahama/ductdelta-app/internal/brain"
	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/store"
	"github.com/nyashahama/ductdelta-app/internal/testkit"
	"github.com/nyashahama/ductdelta-app/internal/web"
)

func TestSyncGroupsQueuedReadingsBeforeGeneration(t *testing.T) {
	for _, mode := range []string{"ordinary", "expired lease", "interrupted then expired lease", "concurrent retry"} {
		t.Run(mode, func(t *testing.T) { checkQueuedReadings(t, mode) })
	}
}

func checkQueuedReadings(t *testing.T, mode string) {
	ctx, cancel := context.WithTimeout(t.Context(), 20*time.Second)
	defer cancel()
	pg := testkit.StartPostgres(t)
	if err := store.MigrateUp(ctx, pg.OwnerDSN); err != nil {
		t.Fatal(err)
	}
	owner := connectOwner(t, ctx, pg.OwnerDSN)
	observer := connectOwner(t, ctx, pg.OwnerDSN)
	pool, err := store.OpenPool(ctx, pg.AppDSN, 0, 5)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	tenant, user, site, asset := uuidText(t, ctx, owner), uuidText(t, ctx, owner), uuidText(t, ctx, owner), uuidText(t, ctx, owner)
	runSQL(t, ctx, owner, "INSERT INTO tenants(id,name) VALUES ($1,'Synthetic')", tenant)
	runSQL(t, ctx, owner, "INSERT INTO users(id,tenant_id,email,name,role) VALUES ($1,$2,'tech@example.test','Technician','tech')", user, tenant)
	runSQL(t, ctx, owner, "INSERT INTO sites(id,tenant_id,name) VALUES ($1,$2,'Plant')", site, tenant)
	runSQL(t, ctx, owner, "INSERT INTO assets(id,tenant_id,site_id,manufacturer_text,model_text) VALUES ($1,$2,$3,'Synthetic','RTU')", asset, tenant, site)
	tenantID, _ := domain.ParseTenantID(tenant)
	userID, _ := domain.ParseUserID(user)
	principal := auth.Principal{TenantID: tenantID, UserID: userID, Role: auth.Tech}
	repo := store.NewSessions(pool)
	start := func() domain.SessionID {
		t.Helper()
		job := uuidText(t, ctx, owner)
		runSQL(t, ctx, owner, "INSERT INTO jobs(id,tenant_id,asset_id,assigned_to,created_by) VALUES ($1,$2,$3,$4,$4)", job, tenant, asset, user)
		jobID, _ := domain.ParseJobID(job)
		id := domain.SessionID(uuid.Must(uuid.NewV7()))
		opened, err := repo.Start(ctx, principal, store.StartSession{ID: id, JobID: jobID, Symptom: "Synthetic fault", Source: "typed"})
		if err != nil || opened.Lease == nil {
			t.Fatalf("start: %#v, %v", opened, err)
		}
		first := domain.StepCard{Kind: domain.StepTest, Title: "Measure", Expected: &domain.Expected{Value: 24, Unit: "VAC"}}
		won, err := repo.Publish(ctx, tenantID, id, *opened.Lease, domain.StepCardPayload{Card: first, StepNumber: 1})
		if err != nil || !won {
			t.Fatalf("first card: %v %v", won, err)
		}
		return id
	}
	main, separate, invalid := start(), start(), start()
	photo := "t/" + tenant + "/uploads/" + uuidText(t, ctx, owner)
	runSQL(t, ctx, owner, `INSERT INTO uploads(key,tenant_id,kind,content_type,bytes,uploaded_by,media_verified_at,sha256)
		VALUES($1,$2,'photo','image/png',100,$3,now(),decode(repeat('ab',32),'hex'))`, photo, tenant, user)
	credentials, err := auth.NewCredentials(bytes.Repeat([]byte("s"), 32))
	if err != nil {
		t.Fatal(err)
	}
	token, err := credentials.NewToken()
	if err != nil {
		t.Fatal(err)
	}
	hash, err := auth.TokenHash(token)
	if err != nil {
		t.Fatal(err)
	}
	runSQL(t, ctx, owner, `INSERT INTO auth_sessions(tenant_id,user_id,token_hash,kind,expires_at,absolute_expires_at)
		VALUES($1,$2,$3,'bearer',now()+interval '1 hour',now()+interval '2 hours')`, tenant, user, hash[:])
	identity := app.NewIdentity(store.NewIdentity(pool, nil), credentials)
	active := app.NewDiagnosis(repo, brain.New(syntheticStepModel{}, nil), ctx, nil)
	t.Cleanup(active.Wait)
	initial := active
	expiry := mode == "expired lease" || mode == "interrupted then expired lease"
	if expiry {
		// Simulate a process unable to generate immediately. An active sweeper can claim expired work.
		paused, cancel := context.WithCancel(ctx)
		cancel()
		initial = app.NewDiagnosis(repo, brain.New(syntheticStepModel{}, nil), paused, nil)
		t.Cleanup(initial.Wait)
	}
	handler := func(diagnosis *app.Diagnosis) http.Handler {
		mux := http.NewServeMux()
		web.RegisterSessions(mux, diagnosis, nil, web.Principal)
		web.RegisterSync(mux)
		return web.Authenticate(identity, credentials, mux)
	}

	hold, err := owner.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = hold.Rollback(context.Background()) }()
	if _, err := hold.Exec(ctx, "SELECT id FROM sessions WHERE id=$1 FOR UPDATE", separate.String()); err != nil {
		t.Fatal(err)
	}
	type object = map[string]any
	event := func(session domain.SessionID, kind string, payload object) object {
		id := uuid.Must(uuid.NewV7()).String()
		return object{"id": id, "resource_id": session.String(), "method": "POST", "path": "/v1/sessions/" + session.String() + "/events",
			"body": object{"id": id, "kind": kind, "payload": payload}}
	}
	reading := func(value int) object {
		return event(main, "reading", object{"v": 1, "for_card_seq": 2, "quantity": object{"value": value, "unit": "VAC"}})
	}
	request := object{"mutations": []object{
		reading(24), event(separate, "note", object{"v": 1, "text": "Independent note"}), reading(25),
		event(invalid, "answer", object{"v": 1, "text": "Wrong answer type", "for_card_seq": 2}),
		reading(26), event(invalid, "note", object{"v": 1, "text": "Dependent note"}),
		event(main, "photo", object{"v": 1, "key": photo}), event(separate, "note", object{"v": 1, "text": "Later independent note"}),
	}}
	raw, err := json.Marshal(request)
	if err != nil {
		t.Fatal(err)
	}
	send := func(ctx context.Context, h http.Handler) <-chan *httptest.ResponseRecorder {
		req := httptest.NewRequestWithContext(ctx, http.MethodPost, "/v1/sync", bytes.NewReader(raw))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Authorization", "Bearer "+token)
		done := make(chan *httptest.ResponseRecorder, 1)
		go func() { result := httptest.NewRecorder(); h.ServeHTTP(result, req); done <- result }()
		return done
	}
	wait := func(done <-chan *httptest.ResponseRecorder) *httptest.ResponseRecorder {
		t.Helper()
		select {
		case out := <-done:
			return out
		case <-ctx.Done():
			t.Fatal(ctx.Err())
			return nil
		}
	}
	initialRequest, interrupt := context.WithCancel(ctx)
	defer interrupt()
	done := send(initialRequest, handler(initial))

	for {
		var blocked bool
		if err := hold.QueryRow(ctx, "SELECT EXISTS(SELECT FROM pg_locks WHERE NOT granted AND pg_backend_pid()=ANY(pg_blocking_pids(pid)))").Scan(&blocked); err != nil {
			t.Fatal(err)
		}
		if blocked {
			break
		}
		select {
		case response := <-done:
			t.Fatalf("batch returned before independent row lock: %s", response.Body.String())
		case <-ctx.Done():
			t.Fatal(ctx.Err())
		case <-time.After(5 * time.Millisecond):
		}
	}
	initial.Wait()
	if mode == "interrupted then expired lease" {
		interrupt()
		wait(done)
	}
	expire := func() {
		t.Helper()
		runSQL(t, ctx, observer, "UPDATE sessions SET pending_step_lease_until=now()-interval '1 second' WHERE id=$1 AND pending_step_for_seq IS NOT NULL", main.String())
		if err := active.Sweep(ctx, false); err != nil {
			t.Fatal(err)
		}
		active.Wait()
	}
	if expiry {
		// Advance any committed partial lease past its deadline while dispatch is still
		// blocked, or after cancellation. The sweeper uses a real runtime connection.
		expire()
	}
	before, err := repo.Get(ctx, principal, main)
	if err != nil {
		t.Fatal(err)
	}
	if len(before.Events) != 2 || before.State.Awaiting == nil || before.State.Awaiting.CardSeq != 2 {
		t.Errorf("while replay is incomplete, got %d events and awaiting card %+v; want the original card at sequence 2", len(before.Events), before.State.Awaiting)
	}
	var concurrent <-chan *httptest.ResponseRecorder
	if mode == "concurrent retry" {
		concurrent = send(ctx, handler(active))
	}
	if err := hold.Rollback(ctx); err != nil {
		t.Fatal(err)
	}
	if mode == "interrupted then expired lease" {
		done = send(ctx, handler(active))
	}
	check := func(out *httptest.ResponseRecorder, allowDuplicate bool) {
		t.Helper()
		var got struct {
			Results []struct {
				Status  int
				Problem struct{ Code string }
			}
		}
		want := []int{201, 201, 201, 409, 201, 424, 201, 201}
		if out.Code != 200 || json.Unmarshal(out.Body.Bytes(), &got) != nil || len(got.Results) != len(want) {
			t.Fatalf("sync response: %d %s", out.Code, out.Body.String())
		}
		var actual []int
		for i, item := range got.Results {
			status := item.Status
			if allowDuplicate && want[i] == 201 && status == 200 {
				status = 201
			}
			actual = append(actual, status)
		}
		if !slices.Equal(actual, want) {
			t.Errorf("mutation statuses %v, want %v", actual, want)
		}
		if got.Results[3].Problem.Code != "invalid_transition" || got.Results[5].Problem.Code != "dependency_failed" {
			t.Errorf("true 4xx must skip only its dependent: %+v", got.Results)
		}
	}
	check(wait(done), mode == "concurrent retry")
	if concurrent != nil {
		check(wait(concurrent), true)
	}
	if mode == "expired lease" {
		// When the HTTP runner is paused, the same durable lease is recovered after commit.
		expire()
	}
	active.Wait()
	actual, err := repo.Get(ctx, principal, main)
	if err != nil {
		t.Fatal(err)
	}
	var kinds []domain.EventKind
	for _, item := range actual.Events {
		kinds = append(kinds, item.Kind)
	}
	if want := []domain.EventKind{domain.EventSymptom, domain.EventStepCard, domain.EventReading, domain.EventReading, domain.EventReading, domain.EventPhoto, domain.EventStepCard}; !slices.Equal(kinds, want) {
		t.Errorf("persisted events %v, want %v", kinds, want)
	}
}
