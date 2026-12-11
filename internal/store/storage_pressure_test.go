package store_test

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"strings"
	"testing"
	"time"

	"github.com/nyashahama/ductdelta-app/internal/app"
	"github.com/nyashahama/ductdelta-app/internal/auth"
	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/jobs"
	"github.com/nyashahama/ductdelta-app/internal/store"
	"github.com/nyashahama/ductdelta-app/internal/testkit"
	"github.com/nyashahama/ductdelta-app/internal/web"
	"github.com/riverqueue/river"
)

func TestStoragePressurePausesUploadsAndIngestUntilHealthy(t *testing.T) {
	ctx := t.Context()
	pg := testkit.StartPostgres(t)
	if err := store.MigrateUp(ctx, pg.OwnerDSN); err != nil {
		t.Fatal(err)
	}
	owner := connectOwner(t, ctx, pg.OwnerDSN)
	fixture := seedServiceFixture(t, ctx, owner, "Synthetic storage pressure")
	runSQL(t, ctx, owner, `UPDATE users SET role='lead' WHERE id=$1`, fixture.user)
	runSQL(t, ctx, owner, `WITH m AS (INSERT INTO manufacturers(name) VALUES ('Synthetic storage pressure') RETURNING id)
		INSERT INTO equipment_models(id,manufacturer_id,family,model_pattern,kind) SELECT $1,id,'Synthetic','.*','rooftop' FROM m`, libraryModel)
	pool, err := store.OpenPool(ctx, pg.AppDSN, 0, 4)
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	objects := &libraryObjects{data: make(map[string][]byte)}
	workers := river.NewWorkers()
	queue, err := store.NewJobClient(pool, &river.Config{Workers: workers, Queues: map[string]river.QueueConfig{"ingest": {MaxWorkers: 2}, "embed": {MaxWorkers: 1}}, FetchPollInterval: 25 * time.Millisecond, FetchCooldown: 5 * time.Millisecond})
	if err != nil {
		t.Fatal(err)
	}
	repo := store.NewLibraryStore(pool, queue)
	model := &libraryAnalyzer{}
	if err := jobs.RegisterLibraryWorkers(workers, jobs.LibraryWorkers{Repository: repo, Objects: objects, Renderer: fixtureRenderer{}, Analyzer: model, Embedder: model}); err != nil {
		t.Fatal(err)
	}
	tenant, _ := domain.ParseTenantID(fixture.tenant)
	user, _ := domain.ParseUserID(fixture.user)
	mux := http.NewServeMux()
	web.RegisterLibrary(mux, app.NewLibrary(repo, objects), func(*http.Request) (auth.Principal, error) {
		return auth.Principal{TenantID: tenant, UserID: user, Role: auth.Lead}, nil
	})
	request := func(method, path, body string) *httptest.ResponseRecorder {
		out := httptest.NewRecorder()
		r := httptest.NewRequest(method, path, strings.NewReader(body))
		r.Header.Set("Content-Type", "application/json")
		mux.ServeHTTP(out, r)
		return out
	}
	observed := time.Now().UTC().Add(-time.Minute)
	set := func(used string) {
		t.Helper()
		observed = observed.Add(time.Second)
		if err := store.RecordStorageUsage(ctx, pg.OwnerDSN, used, observed); err != nil {
			t.Fatal(err)
		}
	}
	set("89.99")
	object := testkit.SyntheticManual()
	body := fmt.Sprintf(`{"kind":"manual","bytes":%d,"content_type":"application/pdf","sha256":"%x"}`, len(object), sha256.Sum256(object))
	slot := request("POST", "/v1/uploads", body)
	var upload app.SignedUpload
	if err := json.Unmarshal(slot.Body.Bytes(), &upload); err != nil || slot.Code != 201 || upload.Key == "" {
		t.Fatalf("healthy upload: %d %s, %v", slot.Code, slot.Body, err)
	}
	if err := objects.Put(ctx, upload.Key, "application/pdf", object); err != nil {
		t.Fatal(err)
	}
	item := fmt.Sprintf(`{"id":"%s","key":"%s","title":"Synthetic manual","kind":"service","equipment_model_ids":["%s"]}`, libraryDoc1, upload.Key, libraryModel)
	if out := request("POST", "/v1/documents", item); out.Code != 201 {
		t.Fatalf("queue document: %d %s", out.Code, out.Body)
	}
	set("90")
	if out := request("POST", "/v1/documents", item); out.Code != 200 || !strings.Contains(out.Body.String(), libraryDoc1) {
		t.Fatalf("acknowledged registration replay during pause: %d %s", out.Code, out.Body)
	}
	if out := request("POST", "/v1/documents", strings.Replace(item, libraryDoc1, libraryDoc2, 1)); out.Code != 503 {
		t.Fatalf("new registration during pause: %d %s", out.Code, out.Body)
	}
	if out := request("POST", "/v1/uploads", body); out.Code != 503 || out.Header().Get("Retry-After") != "60" || !strings.Contains(out.Body.String(), "storage_pressure") || !strings.Contains(out.Body.String(), "database storage is near capacity") {
		t.Fatalf("paused upload: %d %s %v", out.Code, out.Body, out.Header())
	}
	if _, err := pool.Exec(ctx, "UPDATE managed_storage_usage SET used_percent=0"); err == nil {
		t.Fatal("runtime role changed the owner signal")
	}
	if _, err := pool.Exec(ctx, "SELECT used_percent FROM managed_storage_usage"); err == nil {
		t.Fatal("runtime role read the detailed owner signal")
	}
	if err := store.RecordStorageUsage(ctx, pg.OwnerDSN, "0", observed.Add(-time.Second)); err == nil {
		t.Fatal("a stale measurement replaced the latest signal")
	}
	if out := request("GET", "/v1/documents/"+fixture.doc, ""); out.Code != 200 {
		t.Fatalf("document read during pause: %d %s", out.Code, out.Body)
	}
	if out := request("DELETE", "/v1/documents/"+fixture.doc, ""); out.Code != 204 {
		t.Fatalf("document cleanup admission during pause: %d %s", out.Code, out.Body)
	}
	secret := bytes.Repeat([]byte{1}, 32)
	credentials, err := auth.NewCredentials(secret)
	if err != nil {
		t.Fatal(err)
	}
	emails, err := store.NewEmailQueue(pool)
	if err != nil {
		t.Fatal(err)
	}
	identity := app.NewIdentity(store.NewIdentity(pool, emails), credentials)
	email := fixture.user + "@example.test"
	meta := auth.RequestMeta{IP: netip.MustParseAddr("127.0.0.1"), RequestID: "pressure-test"}
	if err := identity.RequestCode(ctx, email, meta); err != nil {
		t.Fatalf("sign-in admission during pause: %v", err)
	}
	var sealed string
	if err := owner.QueryRow(ctx, `SELECT args->'vars'->>'SealedCode' FROM river.river_job
		WHERE kind='send_email' AND args->>'to'=$1`, email).Scan(&sealed); err != nil {
		t.Fatal(err)
	}
	code, err := auth.OpenCode(secret, sealed)
	if err != nil {
		t.Fatal(err)
	}
	if signedIn, err := identity.VerifyCode(ctx, email, code, "mobile", meta); err != nil || signedIn.Principal.TenantID != tenant {
		t.Fatalf("sign-in during pause: %v", err)
	}
	if err := queue.Start(ctx); err != nil {
		t.Fatal(err)
	}
	defer func() {
		stop, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_ = queue.StopAndCancel(stop)
	}()
	await := func(fn func() bool) {
		t.Helper()
		deadline := time.Now().Add(10 * time.Second)
		for !fn() {
			if time.Now().After(deadline) {
				t.Fatal("timed out waiting for the ingest job")
			}
			time.Sleep(25 * time.Millisecond)
		}
	}
	var jobID int64
	await(func() bool {
		return owner.QueryRow(ctx, `SELECT id FROM river.river_job WHERE kind='ingest_document' AND state='scheduled' AND attempt=0 AND COALESCE(cardinality(errors),0)=0 AND metadata->>'snoozes'='1'`).Scan(&jobID) == nil
	})
	if model.attempts.Load() != 0 {
		t.Fatal("queued ingest ran under storage pressure")
	}
	set("89")
	if _, err := queue.JobRetry(ctx, jobID); err != nil {
		t.Fatal(err)
	}
	await(func() bool {
		var status string
		return owner.QueryRow(ctx, `SELECT status FROM documents WHERE id=$1`, libraryDoc1).Scan(&status) == nil && status == "ready"
	})
	if out := request("POST", "/v1/uploads", body); out.Code != 201 {
		t.Fatalf("healthy upload after pause: %d %s", out.Code, out.Body)
	}
}
