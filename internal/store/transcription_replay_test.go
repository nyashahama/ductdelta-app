package store_test

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"slices"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/nyashahama/ductdelta-app/internal/app"
	"github.com/nyashahama/ductdelta-app/internal/auth"
	"github.com/nyashahama/ductdelta-app/internal/brain"
	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/providers/voice"
	"github.com/nyashahama/ductdelta-app/internal/store"
	"github.com/nyashahama/ductdelta-app/internal/testkit"
	"github.com/nyashahama/ductdelta-app/internal/web"
)

type delayedSpeech struct {
	started, release chan struct{}
	calls            atomic.Int32
}

func (s *delayedSpeech) Transcribe(ctx context.Context, _ string, _ []byte) (voice.Transcript, error) {
	if s.calls.Add(1) == 1 {
		close(s.started)
	}
	select {
	case <-ctx.Done():
		return voice.Transcript{}, ctx.Err()
	case <-s.release:
		return voice.Transcript{Text: "Fan is quiet", Confidence: .93}, nil
	}
}

func TestRecordedVoiceFinishesAfterClientDisconnect(t *testing.T) {
	for _, route := range []string{"event", "single sync", "grouped sync"} {
		t.Run(route, func(t *testing.T) { checkVoiceDisconnect(t, route) })
	}
}

func checkVoiceDisconnect(t *testing.T, route string) {
	t.Helper()
	ctx, cancel := context.WithTimeout(t.Context(), 20*time.Second)
	defer cancel()
	pg := testkit.StartPostgres(t)
	if err := store.MigrateUp(ctx, pg.OwnerDSN); err != nil {
		t.Fatal(err)
	}
	owner := connectOwner(t, ctx, pg.OwnerDSN)
	pool, err := store.OpenPool(ctx, pg.AppDSN, 0, 3)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	f := seedServiceFixture(t, ctx, owner, "Synthetic voice replay")
	actor := auth.Principal{TenantID: domain.TenantID(uuid.MustParse(f.tenant)), UserID: domain.UserID(uuid.MustParse(f.user)), Role: auth.Tech}
	identity, credentials, token := syncIdentity(t, owner, pool, actor)
	id := func() string { return uuid.Must(uuid.NewV7()).String() }
	session, job, audioID, noteID := id(), id(), id(), id()
	key := "t/" + f.tenant + "/uploads/" + id()
	runSQL(t, ctx, owner, "INSERT INTO jobs(id,tenant_id,asset_id,assigned_to,created_by) VALUES($1,$2,$3,$4,$4)", job, f.tenant, f.asset, f.user)
	runSQL(t, ctx, owner, "INSERT INTO uploads(key,tenant_id,kind,content_type,bytes,uploaded_by,media_verified_at) VALUES($1,$2,'audio','audio/wav',3,$3,now())", key, f.tenant, f.user)
	repo := store.NewSessions(pool)
	sid := domain.SessionID(uuid.MustParse(session))
	opened, err := repo.Start(ctx, actor, store.StartSession{ID: sid, JobID: domain.JobID(uuid.MustParse(job)), Symptom: "Synthetic inspection", Source: "typed"})
	if err != nil || opened.Lease == nil {
		t.Fatalf("start: %v", err)
	}
	won, err := repo.Publish(ctx, actor.TenantID, sid, *opened.Lease, domain.StepCardPayload{StepNumber: 1, Card: domain.StepCard{Kind: domain.StepAsk, Title: "What do you hear?"}})
	if err != nil || !won {
		t.Fatalf("first card: %v", err)
	}
	speech := &delayedSpeech{started: make(chan struct{}), release: make(chan struct{})}
	release := sync.OnceFunc(func() { close(speech.release) })
	defer release()
	newServer := func(s voice.Transcriber) (*app.Diagnosis, http.Handler) {
		diagnosis := app.NewDiagnosis(repo, brain.New(syntheticStepModel{}, nil), ctx, nil, fixtureAudio{})
		diagnosis.UseTranscriber(s)
		t.Cleanup(diagnosis.Wait)
		mux := http.NewServeMux()
		web.RegisterSessions(mux, diagnosis, nil, web.Principal)
		web.RegisterSync(mux, diagnosis)
		return diagnosis, web.Authenticate(identity, credentials, mux)
	}
	diagnosis, handler := newServer(speech)
	type obj = map[string]any
	path := "/v1/sessions/" + session + "/events"
	event := obj{"id": audioID, "kind": "audio", "payload": obj{"v": 1, "key": key, "duration_ms": 1000, "for_card_seq": 2}}
	body := event
	if route != "event" {
		wrap := func(event obj) obj {
			return obj{"id": event["id"], "method": "POST", "path": path, "resource_id": session, "body": event}
		}
		items := []obj{wrap(event)}
		if route == "grouped sync" {
			items = append(items, wrap(obj{"id": noteID, "kind": "note", "payload": obj{"v": 1, "text": "Synthetic note"}}))
		}
		body = obj{"mutations": items}
		path = "/v1/sync"
	}
	raw, err := json.Marshal(body)
	if err != nil {
		t.Fatal(err)
	}
	send := func(ctx context.Context) *httptest.ResponseRecorder {
		req := httptest.NewRequestWithContext(ctx, http.MethodPost, path, bytes.NewReader(raw))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Authorization", "Bearer "+token)
		out := httptest.NewRecorder()
		handler.ServeHTTP(out, req)
		return out
	}
	first, disconnect := context.WithCancel(ctx)
	defer disconnect()
	returned := make(chan struct{})
	go func() { send(first); close(returned) }()
	select {
	case <-speech.started:
	case <-returned:
		t.Fatal("audio returned before the provider received it")
	case <-ctx.Done():
		t.Fatal(ctx.Err())
	}
	disconnect()
	select {
	case <-returned:
	case <-ctx.Done():
		t.Fatal("a disconnected caller still waits on the speech provider")
	}
	if route == "event" {
		// Another server has its own memory and shares the database claim.
		_, handler = newServer(speech)
		retryCtx, cancel := context.WithTimeout(ctx, 2*time.Second)
		out := send(retryCtx)
		cancel()
		if out.Code != http.StatusServiceUnavailable || speech.calls.Load() != 1 {
			t.Fatalf("second server during active claim: status=%d provider calls=%d", out.Code, speech.calls.Load())
		}
	}
	release()
	diagnosis.Wait()
	assertHistory := func() {
		t.Helper()
		var audio, transcripts, cards, claims, notes int
		err := owner.QueryRow(ctx, `SELECT count(*) FILTER (WHERE id=$2 AND kind='audio'),
			count(*) FILTER (WHERE kind='transcript' AND payload->>'audio_seq'='3' AND payload->>'text'='Fan is quiet'),
			count(*) FILTER (WHERE kind='step_card'),(SELECT count(*) FROM transcription_claims WHERE session_id=$1),
			count(*) FILTER (WHERE id=$3 AND kind='note') FROM session_events WHERE session_id=$1`, session, audioID, noteID).Scan(&audio, &transcripts, &cards, &claims, &notes)
		wantNotes := 0
		if route == "grouped sync" {
			wantNotes = 1
		}
		if err != nil || audio != 1 || transcripts != 1 || cards != 2 || claims != 0 || notes != wantNotes {
			t.Fatalf("audio=%d transcripts=%d cards=%d claims=%d notes=%d err=%v", audio, transcripts, cards, claims, notes, err)
		}
	}
	assertHistory() // The first request is gone and nobody has replayed the audio.
	// Completed audio remains replayable after the clip expires and even when
	// the replacement server has no speech provider.
	runSQL(t, ctx, owner, "UPDATE uploads SET purged_at=now() WHERE key=$1", key)
	_, handler = newServer(nil)
	for range 2 {
		out := send(ctx)
		if out.Code != 200 || !bytes.Contains(out.Body.Bytes(), []byte(audioID)) {
			t.Fatalf("retry: %d %s", out.Code, out.Body)
		}
		if route != "event" {
			statuses := syncItemStatuses(t, out)
			want := []int{200}
			if route == "grouped sync" {
				want = append(want, 200)
			}
			if !slices.Equal(statuses, want) {
				t.Fatalf("retry statuses: %v", statuses)
			}
		}
	}
	diagnosis.Wait()
	assertHistory()
	if n := speech.calls.Load(); n != 1 {
		t.Errorf("one recording issued %d provider calls", n)
	}
}

func TestSyncVoiceNoteCannotHoldLaterWorkDuringSpeechOutage(t *testing.T) {
	ctx, cancel := context.WithTimeout(t.Context(), 30*time.Second)
	defer cancel()
	pg := testkit.StartPostgres(t)
	if err := store.MigrateUp(ctx, pg.OwnerDSN); err != nil {
		t.Fatal(err)
	}
	owner := connectOwner(t, ctx, pg.OwnerDSN)
	pool, err := store.OpenPool(ctx, pg.AppDSN, 0, 3)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	f := seedServiceFixture(t, ctx, owner, "Voice note and typed follow-up")
	actor := auth.Principal{TenantID: domain.TenantID(uuid.MustParse(f.tenant)), UserID: domain.UserID(uuid.MustParse(f.user)), Role: auth.Tech}
	identity, credentials, token := syncIdentity(t, owner, pool, actor)
	id := func() string { return uuid.Must(uuid.NewV7()).String() }
	key := "t/" + f.tenant + "/uploads/" + id()
	runSQL(t, ctx, owner, "INSERT INTO uploads(key,tenant_id,kind,content_type,bytes,uploaded_by,media_verified_at) VALUES($1,$2,'audio','audio/wav',3,$3,now())", key, f.tenant, f.user)
	repo := store.NewSessions(pool)
	diagnosis := app.NewDiagnosis(repo, nil, ctx, nil, fixtureAudio{})
	speech := &recordingSpeech{fail: true}
	diagnosis.UseTranscriber(speech)
	t.Cleanup(diagnosis.Wait)
	mux := http.NewServeMux()
	web.RegisterSessions(mux, diagnosis, nil, web.Principal)
	web.RegisterSync(mux, diagnosis)
	handler := web.Authenticate(identity, credentials, mux)

	type obj = map[string]any
	change := func(action string, body obj) obj {
		eventID := id()
		if action == "events" {
			body["id"] = eventID
		} else {
			body["event_id"] = eventID
		}
		return obj{"id": eventID, "method": "POST", "path": "/v1/sessions/" + f.session + "/" + action, "resource_id": f.session, "body": body}
	}
	send := func(want []int, changes ...obj) *httptest.ResponseRecorder {
		t.Helper()
		raw, err := json.Marshal(obj{"mutations": changes})
		if err != nil {
			t.Fatal(err)
		}
		req := httptest.NewRequestWithContext(ctx, http.MethodPost, "/v1/sync", bytes.NewReader(raw))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Authorization", "Bearer "+token)
		out := httptest.NewRecorder()
		handler.ServeHTTP(out, req)
		if got := syncItemStatuses(t, out); !slices.Equal(got, want) {
			t.Fatalf("sync statuses %v, want %v", got, want)
		}
		return out
	}

	audio := change("events", obj{"kind": "audio", "payload": obj{"v": 1, "key": key, "duration_ms": 1000}})
	note := change("events", obj{"kind": "note", "payload": obj{"v": 1, "text": "Label matches this unit"}})
	send([]int{503}, audio)
	send([]int{503, 201}, audio, note)
	send([]int{503, 200}, audio, note)
	end := change("abandon", obj{"reason": "other"})
	send([]int{200, 200}, audio, end)
	receipt := send([]int{200}, audio)
	if !bytes.Contains(receipt.Body.Bytes(), []byte(`"transcript_status":"unavailable"`)) {
		t.Errorf("missing final receipt for the recording after the visit ended: %s", receipt.Body)
	}

	session, err := repo.Get(ctx, actor, domain.SessionID(uuid.MustParse(f.session)))
	if err != nil {
		t.Fatal(err)
	}
	var kinds []domain.EventKind
	for _, event := range session.Events {
		kinds = append(kinds, event.Kind)
	}
	if !slices.Equal(kinds, []domain.EventKind{domain.EventSymptom, domain.EventAudio, domain.EventNote, domain.EventAbandoned}) {
		t.Fatalf("visit events after retry: %v", kinds)
	}
}
