package store_test

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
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

func TestReviewVoiceSymptomBeforeStartingSession(t *testing.T) {
	ctx := t.Context()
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
	f := seedServiceFixture(t, ctx, owner, "Voice symptom")
	other := seedServiceFixture(t, ctx, owner, "Other tenant")
	actor := auth.Principal{TenantID: domain.TenantID(uuid.MustParse(f.tenant)), UserID: domain.UserID(uuid.MustParse(f.user)), Role: auth.Tech}
	identity, credentials, token := syncIdentity(t, owner, pool, actor)
	id := func() string { return uuid.Must(uuid.NewV7()).String() }
	job, colleague, elsewhere := id(), id(), id()
	runSQL(t, ctx, owner, "INSERT INTO users(id,tenant_id,name,email,role) VALUES($1,$2,'Another technician','second@example.test','tech')", colleague, f.tenant)
	runSQL(t, ctx, owner, `INSERT INTO jobs(id,tenant_id,asset_id,assigned_to,created_by)
		VALUES($1,$2,$3,$4,$4),($5,$2,$3,$6,$6)`, job, f.tenant, f.asset, f.user, elsewhere, colleague)
	_, clip := archiveMediaFixture(t)
	upload := func(user string) string {
		key := "t/" + f.tenant + "/uploads/" + id()
		runSQL(t, ctx, owner, "INSERT INTO uploads(key,tenant_id,kind,content_type,bytes,uploaded_by) VALUES($1,$2,'audio','audio/wav',$3,$4)", key, f.tenant, len(clip), user)
		return key
	}
	key := upload(f.user)
	library := app.NewLibrary(store.NewLibraryStore(pool, nil), audioObjects(domain.UploadKey(key), clip))
	repo := store.NewSessions(pool)
	diagnosis := app.NewDiagnosis(repo, brain.New(syntheticStepModel{}, nil), ctx, nil, library)
	t.Cleanup(diagnosis.Wait)
	mux := http.NewServeMux()
	web.RegisterSessions(mux, diagnosis, nil, web.Principal)
	handler := web.Authenticate(identity, credentials, mux)
	post := func(path string, body map[string]string, bearer string, status int) *httptest.ResponseRecorder {
		t.Helper()
		data, err := json.Marshal(body)
		if err != nil {
			t.Fatal(err)
		}
		req := httptest.NewRequestWithContext(ctx, http.MethodPost, path, bytes.NewReader(data))
		req.Header.Set("Content-Type", "application/json")
		if bearer != "" {
			req.Header.Set("Authorization", "Bearer "+bearer)
		}
		res := httptest.NewRecorder()
		handler.ServeHTTP(res, req)
		if res.Code != status {
			t.Fatalf("POST %s: got %d, want %d: %s", path, res.Code, status, res.Body)
		}
		return res
	}
	path := func(jobID string) string { return "/v1/jobs/" + jobID + "/symptom-transcript" }
	body := map[string]string{"audio_key": key, "expected_asset_id": f.asset}
	post(path(job), body, "", http.StatusUnauthorized)
	post(path(job), body, token, http.StatusServiceUnavailable)
	speech := &delayedSpeech{started: make(chan struct{}), release: make(chan struct{})}
	diagnosis.UseTranscriber(speech)
	post(path(other.job), body, token, http.StatusNotFound)
	post(path(elsewhere), body, token, http.StatusForbidden)
	post(path(f.job), body, token, http.StatusConflict)
	post(path(job), map[string]string{"audio_key": key, "expected_asset_id": id()}, token, http.StatusConflict)
	post(path(job), map[string]string{"audio_key": upload(colleague), "expected_asset_id": f.asset}, token, http.StatusNotFound)
	post(path(job), map[string]string{"audio_key": ""}, token, http.StatusUnprocessableEntity)
	if speech.calls.Load() != 0 {
		t.Fatal("sent a clip to speech before verifying access and media")
	}
	// A second request must not start another paid call for the same clip.
	attempt, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	input := app.SymptomRecording{ExpectedAssetID: domain.AssetID(uuid.MustParse(f.asset)), AudioKey: domain.UploadKey(key)}
	done := make(chan error, 1)
	go func() {
		_, err := diagnosis.TranscribeSymptom(attempt, actor, domain.JobID(uuid.MustParse(job)), input)
		done <- err
	}()
	select {
	case <-speech.started:
		post(path(job), body, token, http.StatusServiceUnavailable)
		cancel()
	case err := <-done:
		t.Fatalf("transcription did not reach speech: %v", err)
	}
	if err := <-done; !errors.Is(err, domain.ErrDegraded) || speech.calls.Load() != 1 {
		t.Fatalf("cancelled or duplicate preview: %v, %d calls", err, speech.calls.Load())
	}
	close(speech.release)
	res := post(path(job), body, token, http.StatusOK)
	var draft struct {
		Text       string  `json:"text"`
		Confidence float64 `json:"confidence"`
	}
	if err := json.Unmarshal(res.Body.Bytes(), &draft); err != nil || draft.Text != "Fan is quiet" || draft.Confidence != .93 {
		t.Fatal(draft, err)
	}
	var untouched bool
	if err := owner.QueryRow(ctx, `SELECT referenced_at IS NULL AND NOT EXISTS(SELECT 1 FROM sessions WHERE job_id=$2)
		FROM uploads WHERE key=$1`, key, job).Scan(&untouched); err != nil || !untouched {
		t.Fatalf("preview committed the clip or opened a session: %v", err)
	}
	session := id()
	body["id"], body["job_id"], body["symptom"], body["source"] = session, job, "Fan is quiet upstairs", "voice"
	post("/v1/sessions", body, token, http.StatusCreated)
	state, err := repo.Get(ctx, actor, domain.SessionID(uuid.MustParse(session)))
	if err != nil || len(state.Events) == 0 {
		t.Fatal(err)
	}
	var symptom domain.SymptomPayload
	if err := json.Unmarshal(state.Events[0].Payload, &symptom); err != nil || symptom.Text != body["symptom"] ||
		symptom.Source != "voice" || string(symptom.AudioKey) != key || speech.calls.Load() != 2 {
		t.Fatalf("wrong confirmed symptom: %+v, %v", symptom, err)
	}
}
