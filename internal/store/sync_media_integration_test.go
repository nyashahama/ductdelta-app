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
	for _, tc := range []struct {
		name    string
		invalid bool
	}{{"valid photo", false}, {"invalid photo", true}} {
		t.Run(tc.name, func(t *testing.T) { checkDisconnectedSyncPhoto(t, tc.invalid) })
	}
}

func checkDisconnectedSyncPhoto(t *testing.T, invalid bool) {
	t.Helper()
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
	if invalid {
		data[second] = []byte("synthetic invalid PNG")
	}
	for upload, b := range data {
		runSQL(t, ctx, owner, "INSERT INTO uploads(key,tenant_id,kind,content_type,bytes,uploaded_by) VALUES ($1,$2,'photo','image/png',$3,$4)", upload, f.tenant, len(b), f.user)
	}
	objects := &delayedSyncPhotos{sessionPhotos: sessionPhotos{&libraryObjects{data: data}}, slow: second, reading: make(chan struct{}), release: make(chan struct{})}
	resume := sync.OnceFunc(func() { close(objects.release) })
	media := app.NewLibrary(store.NewLibraryStore(pool, nil), objects)
	diagnosis := app.NewDiagnosis(store.NewSessions(pool), brain.New(syntheticStepModel{}, nil), ctx, nil, media)
	t.Cleanup(diagnosis.Wait)
	defer resume()
	mux := http.NewServeMux()
	web.RegisterSessions(mux, diagnosis, nil, web.Principal)
	web.RegisterSync(mux, diagnosis)
	h := web.Authenticate(identity, credentials, mux)

	type obj = map[string]any
	note := func(target string) obj {
		id := newID()
		return obj{"id": id, "resource_id": target, "method": "POST", "path": "/v1/sessions/" + target + "/events",
			"body": obj{"id": id, "kind": "note", "payload": obj{"v": 1, "text": "Synthetic observation"}}}
	}
	raw, err := json.Marshal(obj{"mutations": []obj{
		{"id": newID(), "resource_id": session, "method": "POST", "path": "/v1/sessions",
			"body": obj{"id": session, "job_id": job, "symptom": "Synthetic inspection", "source": "typed", "photo_keys": []string{first, second}}},
		note(session), note(f.session),
	}})
	if err != nil {
		t.Fatal(err)
	}
	send := func(ctx context.Context) *httptest.ResponseRecorder {
		req := httptest.NewRequestWithContext(ctx, http.MethodPost, "/v1/sync", bytes.NewReader(raw))
		req.Header.Set("Authorization", "Bearer "+token)
		req.Header.Set("Content-Type", "application/json")
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		return rec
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

	disconnect()
	select {
	case out := <-done:
		if bytes.Contains(out.Body.Bytes(), []byte(`"results"`)) {
			t.Fatal("disconnected group acknowledged items")
		}
	case <-ctx.Done():
		t.Fatal("disconnect did not release the request")
	}
	resume()
	diagnosis.Wait()
	out := send(ctx)
	var reply struct{ Results []struct{ Status int } }
	if out.Code != 200 || json.Unmarshal(out.Body.Bytes(), &reply) != nil {
		t.Fatalf("retry returned %d %s", out.Code, out.Body)
	}
	var statuses []int
	for _, item := range reply.Results {
		statuses = append(statuses, item.Status)
	}
	want := []int{201, 201, 201}
	if invalid {
		want = []int{422, 424, 201}
	}
	if !slices.Equal(statuses, want) {
		t.Errorf("retry statuses %v, want %v", statuses, want)
	}
	if calls := objects.calls.Load(); calls != 1 {
		t.Errorf("retry downloaded the slow photo %d times, want 1", calls)
	}
	var verified, references int
	if err := owner.QueryRow(ctx, "SELECT count(media_verified_at),count(referenced_at) FROM uploads WHERE key IN ($1,$2)", first, second).Scan(&verified, &references); err != nil {
		t.Fatal(err)
	}
	if invalid && (verified != 1 || references != 0) || !invalid && (verified != 2 || references != 2) {
		t.Errorf("verified photos=%d referenced photos=%d", verified, references)
	}
}
