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
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/nyashahama/ductdelta-app/internal/app"
	"github.com/nyashahama/ductdelta-app/internal/auth"
	"github.com/nyashahama/ductdelta-app/internal/brain"
	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/store"
	"github.com/nyashahama/ductdelta-app/internal/testkit"
	"github.com/nyashahama/ductdelta-app/internal/web"
)

func TestSyncGroupsQueuedReadingsBeforeGeneration(t *testing.T) {
	for _, mode := range []string{"ordinary", "expired lease", "interrupted then expired lease", "concurrent retry", "degraded audio", "abandoned before transcription", "commit failure", "server deadline"} {
		t.Run(mode, func(t *testing.T) { checkQueuedReadings(t, mode) })
	}
}

func checkQueuedReadings(t *testing.T, mode string) {
	ctx, cancel := context.WithTimeout(t.Context(), 45*time.Second)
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
	if mode == "commit failure" {
		runSQL(t, ctx, owner, `CREATE FUNCTION synthetic_fail_sync_commit() RETURNS trigger LANGUAGE plpgsql AS $$
			BEGIN RAISE EXCEPTION 'synthetic commit failure'; END $$`)
		runSQL(t, ctx, owner, `CREATE CONSTRAINT TRIGGER synthetic_fail_sync_commit AFTER INSERT ON session_events
			DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.kind = 'reading') EXECUTE FUNCTION synthetic_fail_sync_commit()`)
	}
	photo := "t/" + tenant + "/uploads/" + uuidText(t, ctx, owner)
	runSQL(t, ctx, owner, `INSERT INTO uploads(key,tenant_id,kind,content_type,bytes,uploaded_by,media_verified_at,sha256)
		VALUES($1,$2,'photo','image/png',100,$3,now(),decode(repeat('ab',32),'hex'))`, photo, tenant, user)
	identity, credentials, token := syncIdentity(t, owner, pool, principal)
	hasAudio := mode == "degraded audio" || mode == "interrupted then expired lease" || mode == "abandoned before transcription"
	var audio string
	if hasAudio {
		audio = "t/" + tenant + "/uploads/" + uuidText(t, ctx, owner)
		runSQL(t, ctx, owner, `INSERT INTO uploads(key,tenant_id,kind,content_type,bytes,uploaded_by,media_verified_at)
			VALUES($1,$2,'audio','audio/wav',3,$3,now())`, audio, tenant, user)
	}
	speech := &recordingSpeech{fail: mode == "degraded audio"}
	active := app.NewDiagnosis(repo, brain.New(syntheticStepModel{}, nil), ctx, nil, fixtureAudio{})
	active.UseTranscriber(speech)
	t.Cleanup(active.Wait)
	initial := active
	expiry := mode == "expired lease" || mode == "interrupted then expired lease"
	if expiry {
		// Simulate a process unable to generate immediately. An active sweeper can claim expired work.
		paused, cancel := context.WithCancel(ctx)
		cancel()
		initial = app.NewDiagnosis(repo, brain.New(syntheticStepModel{}, nil), paused, nil, fixtureAudio{})
		initial.UseTranscriber(speech)
		t.Cleanup(initial.Wait)
	}
	handler := func(diagnosis *app.Diagnosis) http.Handler {
		mux := http.NewServeMux()
		web.RegisterSessions(mux, diagnosis, nil, web.Principal)
		web.RegisterSync(mux, diagnosis)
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
	mutations := []object{reading(24)}
	if hasAudio {
		mutations = append(mutations, event(main, "audio", object{"v": 1, "key": audio, "duration_ms": 1000}))
	}
	invalidIndex := len(mutations) + 2
	mutations = append(mutations,
		event(separate, "note", object{"v": 1, "text": "Independent note"}), reading(25),
		event(invalid, "answer", object{"v": 1, "text": "Wrong answer type", "for_card_seq": 2}),
		reading(26), event(invalid, "note", object{"v": 1, "text": "Dependent note"}),
		event(main, "photo", object{"v": 1, "key": photo}), event(separate, "note", object{"v": 1, "text": "Later independent note"}),
	)
	var endID string
	if mode == "abandoned before transcription" {
		endID = uuid.Must(uuid.NewV7()).String()
		mutations = append(mutations, object{"id": endID, "resource_id": main.String(), "method": "POST",
			"path": "/v1/sessions/" + main.String() + "/abandon", "body": object{"event_id": endID, "reason": "other"}})
	}
	request := object{"mutations": mutations}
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
	if mode == "server deadline" {
		// Keep the row locked until the server's own mutation deadline expires.
		out := wait(done)
		var problem struct {
			Code    string
			Results json.RawMessage
		}
		if err := json.Unmarshal(out.Body.Bytes(), &problem); err != nil || out.Code != http.StatusServiceUnavailable || problem.Code != "degraded" || problem.Results != nil {
			t.Fatalf("timed-out batch returned %d %s", out.Code, out.Body.String())
		}
	}
	initial.Wait()
	if hasAudio && speech.calls != 0 {
		t.Error("transcription began before the group committed")
	}
	if mode == "interrupted then expired lease" {
		interrupt()
		if out := wait(done); bytes.Contains(out.Body.Bytes(), []byte(`"results"`)) {
			t.Fatal("interrupted batch reported per-item successes")
		}
		var referenced bool
		if err := observer.QueryRow(ctx, "SELECT referenced_at IS NOT NULL FROM uploads WHERE key=$1", audio).Scan(&referenced); err != nil || referenced {
			t.Fatalf("interrupted batch left the audio referenced: %t, %v", referenced, err)
		}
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
	if mode == "interrupted then expired lease" || mode == "server deadline" {
		done = send(ctx, handler(active))
	}
	if mode == "commit failure" {
		out := wait(done)
		if out.Code != 500 || bytes.Contains(out.Body.Bytes(), []byte(`"results"`)) {
			t.Fatalf("failed commit reported per-item successes: %d %s", out.Code, out.Body.String())
		}
		for _, id := range []domain.SessionID{main, separate} {
			got, err := repo.Get(ctx, principal, id)
			if err != nil || len(got.Events) != 2 {
				t.Fatalf("session %s wrote events despite commit failure: %v, %v", id, got.Events, err)
			}
		}
		return
	}
	check := func(out *httptest.ResponseRecorder, allowDuplicate bool, wantAudio int) {
		t.Helper()
		var got struct {
			Results []struct {
				Status  int
				Problem struct{ Code string }
				Body    struct {
					TranscriptStatus string                  `json:"transcript_status"`
					Event            *domain.Event           `json:"event"`
					Equipment        *store.SessionEquipment `json:"equipment_at_start"`
					Events           json.RawMessage         `json:"events"`
				}
			}
		}
		want := []int{201, 201, 201, 409, 201, 424, 201, 201}
		if hasAudio {
			want = slices.Insert(want, 1, wantAudio)
		}
		if mode == "abandoned before transcription" {
			want = append(want, 200)
		}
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
		if got.Results[invalidIndex].Problem.Code != "invalid_transition" || got.Results[invalidIndex+2].Problem.Code != "dependency_failed" {
			t.Errorf("true 4xx must skip only its dependent: %+v", got.Results)
		}
		if mode == "abandoned before transcription" {
			if got.Results[1].Body.TranscriptStatus != "unavailable" {
				t.Error("accepted audio should disclose that its transcript is unavailable")
			}
			end := got.Results[len(got.Results)-1].Body
			if end.Event == nil || end.Event.ID.String() != endID || end.Event.Kind != domain.EventAbandoned ||
				end.Event.Seq < 2 || !bytes.Contains(end.Event.Payload, []byte(`"other"`)) {
				t.Errorf("missing confirmed ending in the receipt: %+v", end.Event)
			}
			if end.Equipment == nil || end.Equipment.ID.String() != asset ||
				len(end.Events) != 0 && string(end.Events) != "null" {
				t.Errorf("expected the original unit without a full transcript, got %+v", end)
			}
		}
	}
	wantAudio := 201
	if mode == "degraded audio" {
		wantAudio = 503
	}
	check(wait(done), mode == "concurrent retry", wantAudio)
	if concurrent != nil {
		check(wait(concurrent), true, wantAudio)
	}
	if mode == "degraded audio" {
		if speech.calls != 1 {
			t.Fatalf("provider received %d calls, want one failed attempt", speech.calls)
		}
		var count int
		if err := observer.QueryRow(ctx, "SELECT count(*) FROM session_events WHERE session_id=$1 AND kind='audio'", main.String()).Scan(&count); err != nil || count != 1 {
			t.Fatalf("accepted audio was not durable after 503: rows=%d, err=%v", count, err)
		}
		speech.fail = false
		for range 2 {
			check(wait(send(ctx, handler(active))), true, 200)
		}
		if speech.calls != 2 {
			t.Errorf("provider received %d calls, want one failure and one successful retry", speech.calls)
		}
	}
	if mode == "interrupted then expired lease" && speech.calls != 1 {
		t.Errorf("provider received %d calls, want one after retry committed", speech.calls)
	}
	if mode == "abandoned before transcription" {
		check(wait(send(ctx, handler(active))), true, 200)
		if speech.calls != 0 {
			t.Errorf("provider received %d calls after abandonment, want zero", speech.calls)
		}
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
	want := []domain.EventKind{domain.EventSymptom, domain.EventStepCard, domain.EventReading, domain.EventReading, domain.EventReading, domain.EventPhoto, domain.EventStepCard}
	if hasAudio {
		want = slices.Insert(want, 3, domain.EventAudio)
	}
	if mode == "abandoned before transcription" {
		want[len(want)-1] = domain.EventAbandoned
	} else if hasAudio {
		// The committed transcript and next card may publish in either order.
		if len(kinds) == len(want)+1 && kinds[len(want)-1] == domain.EventTranscript {
			want = slices.Insert(want, len(want)-1, domain.EventTranscript)
		} else {
			want = append(want, domain.EventTranscript)
		}
	}
	if !slices.Equal(kinds, want) {
		t.Errorf("persisted events %v, want %v", kinds, want)
	}
}

func syncIdentity(t *testing.T, owner *pgx.Conn, pool *pgxpool.Pool, actor auth.Principal) (*app.Identity, *auth.Credentials, string) {
	t.Helper()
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
	runSQL(t, t.Context(), owner, `INSERT INTO auth_sessions(tenant_id,user_id,token_hash,kind,expires_at,absolute_expires_at)
		VALUES($1,$2,$3,'bearer',now()+interval '1 hour',now()+interval '2 hours')`, actor.TenantID.String(), actor.UserID.String(), hash[:])
	identity := app.NewIdentity(store.NewIdentity(pool, nil), credentials)
	return identity, credentials, token
}
