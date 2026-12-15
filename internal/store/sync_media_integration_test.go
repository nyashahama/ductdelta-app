package store_test

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"slices"
	"sync"
	"sync/atomic"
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

type delayedSyncPhotos struct {
	sessionPhotos
	slow             string
	reading, release chan struct{}
	calls            atomic.Int32
}

func (s *delayedSyncPhotos) Get(ctx context.Context, key string) (io.ReadCloser, error) {
	if key == s.slow {
		if s.calls.Add(1) == 1 {
			close(s.reading)
		}
		select {
		case <-s.release:
		case <-ctx.Done():
			return nil, ctx.Err()
		}
	}
	return s.sessionPhotos.Get(ctx, key)
}

func TestSyncRetainsMediaVerificationAfterDisconnect(t *testing.T) {
	for _, scenario := range []string{"valid photo", "invalid photo", "wrong declared checksum", "single start", "independent prior note", "service restart", "upload completed after first request"} {
		t.Run(scenario, func(t *testing.T) { checkDisconnectedSyncPhoto(t, scenario) })
	}
}

func TestSyncCanReplaceSweptUpload(t *testing.T) {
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
	f := seedServiceFixture(t, ctx, owner, "Overnight visit")
	actor := auth.Principal{TenantID: domain.TenantID(uuid.MustParse(f.tenant)), UserID: domain.UserID(uuid.MustParse(f.user)), Role: auth.Tech}
	identity, credentials, token := syncIdentity(t, owner, pool, actor)
	diagnosis := app.NewDiagnosis(store.NewSessions(pool), brain.New(syntheticStepModel{}, nil), ctx, nil)
	t.Cleanup(diagnosis.Wait)
	mux := http.NewServeMux()
	web.RegisterSessions(mux, diagnosis, nil, web.Principal)
	web.RegisterField(mux, app.NewField(store.NewField(pool)), credentials)
	web.RegisterSync(mux, diagnosis)
	handler := web.Authenticate(identity, credentials, mux)

	id := func() string { return uuid.Must(uuid.NewV7()).String() }
	upload := func(age int) string {
		key := "t/" + f.tenant + "/uploads/" + id()
		runSQL(t, ctx, owner, `INSERT INTO uploads(key,tenant_id,kind,content_type,bytes,uploaded_by,created_at,media_verified_at,sha256)
			VALUES ($1,$2,'photo','image/png',100,$3,now()-$4*interval '1 hour',now(),decode(repeat('ab',32),'hex'))`, key, f.tenant, f.user, age)
		return key
	}
	old := upload(25)
	objects := &deletionProbe{calls: map[string]int{}}
	sweep := app.Retention{Repository: store.NewRetention(pool), Objects: objects}
	if err := sweep.SweepUploads(ctx, false); err != nil || objects.calls[old] != 1 {
		t.Fatalf("sweep removed the old upload %d times, error %v", objects.calls[old], err)
	}
	type obj = map[string]any
	eventID, assetID, mutationID := id(), id(), id()
	send := func(session, photo, label string) *httptest.ResponseRecorder {
		t.Helper()
		raw, err := json.Marshal(obj{"mutations": []obj{
			{"id": eventID, "resource_id": session, "method": "POST", "path": "/v1/sessions/" + session + "/events",
				"body": obj{"id": eventID, "kind": "photo", "payload": obj{"v": 1, "key": photo}}},
			{"id": mutationID, "resource_id": f.job, "method": "POST", "path": "/v1/assets",
				"body": obj{"id": assetID, "site_id": f.site, "manufacturer_text": "Synthetic", "model_text": "RTU", "nameplate_photo_key": label}},
		}})
		if err != nil {
			t.Fatal(err)
		}
		return postSyncPhotos(ctx, handler, token, raw)
	}
	for _, tc := range []struct{ session, eventCode string }{{f.session, "upload_not_found"}, {id(), "not_found"}} {
		out := send(tc.session, old, old)
		got := syncPhotoResults(t, out)
		if len(got) != 2 || got[0].ID != eventID || got[0].Status != 404 || got[0].Problem.Code != tc.eventCode ||
			got[1].ID != mutationID || got[1].Status != 404 || got[1].Problem.Code != "upload_not_found" || bytes.Contains(out.Body.Bytes(), []byte(old)) {
			t.Fatalf("distinguish missing attachments from missing visits without exposing keys: %s", out.Body)
		}
	}
	photo, label := upload(0), upload(0)
	for range 2 {
		out := send(f.session, photo, label)
		got := syncPhotoResults(t, out)
		if len(got) != 2 || got[0].ID != eventID || got[1].ID != mutationID {
			t.Fatalf("missing receipts for replacement: %s", out.Body)
		}
		for _, item := range got {
			if item.Status != http.StatusCreated && item.Status != http.StatusOK {
				t.Fatalf("replacement or exact retry failed: %s", out.Body)
			}
		}
	}
	var linked bool
	if err := owner.QueryRow(ctx, `SELECT (SELECT count(*) FROM session_events WHERE session_id=$1 AND kind='photo')=1
		AND EXISTS(SELECT FROM session_events WHERE id=$2 AND payload->>'key'=$3)
		AND EXISTS(SELECT FROM assets WHERE id=$4 AND nameplate_photo_key=$5)
		AND (SELECT count(referenced_at) FROM uploads WHERE key IN ($3,$5))=2`,
		f.session, eventID, photo, assetID, label).Scan(&linked); err != nil || !linked {
		t.Fatalf("replacement lost or duplicated evidence, linked=%t, err=%v", linked, err)
	}
}

func checkDisconnectedSyncPhoto(t *testing.T, scenario string) {
	t.Helper()
	invalid := scenario == "invalid photo" || scenario == "wrong declared checksum"
	priorNote := scenario == "independent prior note"
	single := scenario == "single start" || priorNote
	pendingUpload := scenario == "upload completed after first request"
	ctx, cancel := context.WithTimeout(t.Context(), 20*time.Second)
	defer cancel()
	pg := testkit.StartPostgres(t)
	if err := store.MigrateUp(ctx, pg.OwnerDSN); err != nil {
		t.Fatal(err)
	}
	owner := connectOwner(t, ctx, pg.OwnerDSN)
	pool, err := store.OpenPool(ctx, pg.AppDSN, 0, 2)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	f := seedServiceFixture(t, ctx, owner, "Synthetic photo replay")
	actor := auth.Principal{TenantID: domain.TenantID(uuid.MustParse(f.tenant)), UserID: domain.UserID(uuid.MustParse(f.user)), Role: auth.Tech}
	identity, credentials, token := syncIdentity(t, owner, pool, actor)
	newID := func() string { return uuid.Must(uuid.NewV7()).String() }
	job, session := newID(), newID()
	runSQL(t, ctx, owner, "INSERT INTO jobs(id,tenant_id,asset_id,assigned_to,created_by) VALUES ($1,$2,$3,$4,$4)", job, f.tenant, f.asset, f.user)
	key := func() string { return "t/" + f.tenant + "/uploads/" + newID() }
	first, second := key(), key()
	photo := originalPNGFixture(t)
	data := map[string][]byte{first: photo, second: photo}
	if scenario == "invalid photo" {
		data[second] = []byte("synthetic invalid PNG")
	}
	for upload, b := range data {
		runSQL(t, ctx, owner, "INSERT INTO uploads(key,tenant_id,kind,content_type,bytes,uploaded_by) VALUES ($1,$2,'photo','image/png',$3,$4)", upload, f.tenant, len(b), f.user)
	}
	if scenario == "wrong declared checksum" {
		wrong := sha256.Sum256([]byte("different original bytes"))
		runSQL(t, ctx, owner, "UPDATE uploads SET sha256=$2 WHERE key=$1", second, wrong[:])
	}
	objects := &delayedSyncPhotos{sessionPhotos: sessionPhotos{&libraryObjects{data: data}}, slow: second, reading: make(chan struct{}), release: make(chan struct{})}
	resume := sync.OnceFunc(func() { close(objects.release) })
	media := app.NewLibrary(store.NewLibraryStore(pool, nil), objects)
	defer resume()
	startService := func(root context.Context) (*app.Diagnosis, http.Handler) {
		diagnosis := app.NewDiagnosis(store.NewSessions(pool), brain.New(syntheticStepModel{}, nil), root, nil, media)
		t.Cleanup(diagnosis.Wait)
		mux := http.NewServeMux()
		web.RegisterSessions(mux, diagnosis, nil, web.Principal)
		web.RegisterSync(mux, diagnosis)
		return diagnosis, web.Authenticate(identity, credentials, mux)
	}
	root, stop := context.WithCancel(ctx)
	defer stop()
	diagnosis, h := startService(root)

	type obj = map[string]any
	note := func(target string) obj {
		id := newID()
		return obj{"id": id, "resource_id": target, "method": "POST", "path": "/v1/sessions/" + target + "/events",
			"body": obj{"id": id, "kind": "note", "payload": obj{"v": 1, "text": "Synthetic observation"}}}
	}
	items := []obj{
		{"id": newID(), "resource_id": session, "method": "POST", "path": "/v1/sessions",
			"body": obj{"id": session, "job_id": job, "symptom": "Synthetic inspection", "source": "typed", "photo_keys": []string{first, second}}},
	}
	if priorNote {
		items = append([]obj{note(f.session)}, items...)
	} else if !single {
		items = append(items, note(session), note(f.session))
	}
	raw, err := json.Marshal(obj{"mutations": items})
	if err != nil {
		t.Fatal(err)
	}
	send := func(ctx context.Context) *httptest.ResponseRecorder {
		return postSyncPhotos(ctx, h, token, raw)
	}
	if pendingUpload {
		delete(data, second)
		out := send(ctx)
		if got := syncItemStatuses(t, out); !slices.Equal(got, []int{422, 424, 201}) {
			t.Fatalf("before PUT, sync statuses = %v", got)
		}
		if err := objects.Put(ctx, second, "image/png", photo); err != nil {
			t.Fatal(err)
		}
	}
	firstRequest, disconnect := context.WithCancel(ctx)
	defer disconnect()
	done := make(chan *httptest.ResponseRecorder, 1)
	go func() { done <- send(firstRequest) }()
	select {
	case <-objects.reading:
	case out := <-done:
		t.Fatalf("sync returned before validating the second file: %d %s", out.Code, out.Body)
	case <-ctx.Done():
		t.Fatal(ctx.Err())
	}

	// The first digest is durable while the second read is still in progress.
	// Neither a session nor a reference can become visible before group commit.
	digest := sha256.Sum256(photo)
	var firstVerified, anyReferences, sessionExists bool
	if err := owner.QueryRow(ctx, `SELECT
		EXISTS(SELECT FROM uploads WHERE key=$1 AND media_verified_at IS NOT NULL AND sha256=$4),
		EXISTS(SELECT FROM uploads WHERE key IN ($1,$2) AND referenced_at IS NOT NULL),
		EXISTS(SELECT FROM sessions WHERE id=$3)`, first, second, session, digest[:]).Scan(&firstVerified, &anyReferences, &sessionExists); err != nil {
		t.Fatal(err)
	}
	if !firstVerified || anyReferences || sessionExists {
		t.Errorf("while reading second photo: first verified=%v references=%v session=%v", firstVerified, anyReferences, sessionExists)
	}
	if n := pool.Stat().AcquiredConns(); n != 0 {
		t.Errorf("object read holds %d runtime database connections", n)
	}
	if scenario == "valid photo" {
		checkForeignPhotoReplay(t, ctx, owner, pool, h, f, second)
	} else if priorNote {
		var notes int
		if err := owner.QueryRow(ctx, "SELECT count(*) FROM session_events WHERE session_id=$1 AND kind='note'", f.session).Scan(&notes); err != nil || notes != 1 {
			t.Fatalf("independent item before slow upload: %d notes, %v", notes, err)
		}
	}

	disconnect()
	select {
	case out := <-done:
		if bytes.Contains(out.Body.Bytes(), []byte(`"results"`)) {
			t.Fatal("disconnected group acknowledged items")
		}
	case <-ctx.Done():
		t.Fatal("disconnect did not release the request")
	}
	wantReads := int32(1)
	if scenario == "service restart" {
		stop()
		drained := make(chan struct{})
		go func() { diagnosis.Wait(); close(drained) }()
		select {
		case <-drained:
		case <-time.After(3 * time.Second):
			t.Fatal("server shutdown did not cancel its object read")
		}
		diagnosis, h = startService(ctx)
		wantReads = 2
	}
	resume()
	diagnosis.Wait()
	out := send(ctx)
	want := []int{201, 201, 201}
	if invalid {
		want = []int{422, 424, 201}
	} else if priorNote {
		want = []int{200, 201}
	} else if single {
		want = []int{201}
	} else if pendingUpload {
		want = []int{201, 201, 200}
	}
	if statuses := syncItemStatuses(t, out); !slices.Equal(statuses, want) {
		t.Errorf("retry statuses %v, want %v", statuses, want)
	}
	if calls := objects.calls.Load(); calls != wantReads {
		t.Errorf("retry downloaded the slow photo %d times, want %d", calls, wantReads)
	}
	var verified, references int
	if err := owner.QueryRow(ctx, "SELECT count(media_verified_at),count(referenced_at) FROM uploads WHERE key IN ($1,$2)", first, second).Scan(&verified, &references); err != nil {
		t.Fatal(err)
	}
	if invalid && (verified != 1 || references != 0) || !invalid && (verified != 2 || references != 2) {
		t.Errorf("verified photos=%d referenced photos=%d", verified, references)
	}
}

func postSyncPhotos(ctx context.Context, h http.Handler, token string, body []byte) *httptest.ResponseRecorder {
	req := httptest.NewRequestWithContext(ctx, http.MethodPost, "/v1/sync", bytes.NewReader(body))
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("Content-Type", "application/json")
	out := httptest.NewRecorder()
	h.ServeHTTP(out, req)
	return out
}

// Each technician owns the job they are starting, but neither owns the photo.
func checkForeignPhotoReplay(t *testing.T, ctx context.Context, owner *pgx.Conn, pool *pgxpool.Pool, h http.Handler, local serviceFixture, photo string) {
	t.Helper()
	id := func() string { return uuid.Must(uuid.NewV7()).String() }
	colleague := local
	colleague.user = id()
	runSQL(t, ctx, owner, "INSERT INTO users(id,tenant_id,email,name,role) VALUES ($1,$2,$3,'Other technician','tech')", colleague.user, colleague.tenant, colleague.user+"@example.test")
	otherTenant := seedServiceFixture(t, ctx, owner, "Other synthetic tenant")
	for _, f := range []serviceFixture{colleague, otherTenant} {
		p := auth.Principal{TenantID: domain.TenantID(uuid.MustParse(f.tenant)), UserID: domain.UserID(uuid.MustParse(f.user)), Role: auth.Tech}
		_, _, token := syncIdentity(t, owner, pool, p)
		job, session, event := id(), id(), id()
		runSQL(t, ctx, owner, "INSERT INTO jobs(id,tenant_id,asset_id,assigned_to,created_by) VALUES ($1,$2,$3,$4,$4)", job, f.tenant, f.asset, f.user)
		type obj = map[string]any
		raw, err := json.Marshal(obj{"mutations": []obj{
			{"id": id(), "resource_id": session, "method": "POST", "path": "/v1/sessions",
				"body": obj{"id": session, "job_id": job, "symptom": "Synthetic inspection", "photo_keys": []string{photo}}},
			{"id": event, "resource_id": session, "method": "POST", "path": "/v1/sessions/" + session + "/events",
				"body": obj{"id": event, "kind": "note", "payload": obj{"v": 1, "text": "Synthetic observation"}}},
		}})
		if err != nil {
			t.Fatal(err)
		}
		requestCtx, cancel := context.WithTimeout(ctx, 3*time.Second)
		out := postSyncPhotos(requestCtx, h, token, raw)
		cancel()
		got := syncPhotoResults(t, out)
		if len(got) != 2 || got[0].Status != 404 || got[0].Problem.Code != "upload_not_found" ||
			got[1].Status != 424 || bytes.Contains(out.Body.Bytes(), []byte(photo)) {
			t.Fatalf("another technician's pending photo returned %s", out.Body)
		}
	}
}

type syncPhotoResult struct {
	ID      string
	Status  int
	Problem struct{ Code string }
}

func syncPhotoResults(t *testing.T, out *httptest.ResponseRecorder) []syncPhotoResult {
	t.Helper()
	var reply struct{ Results []syncPhotoResult }
	if out.Code != 200 || json.Unmarshal(out.Body.Bytes(), &reply) != nil {
		t.Fatalf("sync returned %d %s", out.Code, out.Body)
	}
	return reply.Results
}

func syncItemStatuses(t *testing.T, out *httptest.ResponseRecorder) []int {
	t.Helper()
	var statuses []int
	for _, item := range syncPhotoResults(t, out) {
		statuses = append(statuses, item.Status)
	}
	return statuses
}
