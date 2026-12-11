package store_test

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	"image/png"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/nyashahama/ductdelta-app/internal/app"
	"github.com/nyashahama/ductdelta-app/internal/auth"
	"github.com/nyashahama/ductdelta-app/internal/config"
	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/jobs"
	"github.com/nyashahama/ductdelta-app/internal/library"
	"github.com/nyashahama/ductdelta-app/internal/llm"
	"github.com/nyashahama/ductdelta-app/internal/providers/blob"
	"github.com/nyashahama/ductdelta-app/internal/store"
	"github.com/nyashahama/ductdelta-app/internal/testkit"
	"github.com/nyashahama/ductdelta-app/internal/web"
	"github.com/riverqueue/river"
	"github.com/riverqueue/river/riverdriver/riverpgxv5"
	"github.com/riverqueue/river/rivertype"
)

const (
	libraryTenant      = "0190a000-0000-7000-8000-00000000000a"
	libraryLead        = "0190a000-0000-7000-8000-00000000000b"
	libraryModel       = "0190a000-0000-7000-8000-00000000000c"
	libraryDoc1        = "0190a000-0000-7000-8000-00000000000d"
	libraryDoc2        = "0190a000-0000-7000-8000-00000000000e"
	libraryOtherTenant = "0190a000-0000-7000-8000-000000000010"
	libraryOtherLead   = "0190a000-0000-7000-8000-000000000011"
)

type libraryHarness struct {
	cluster  *testkit.Postgres
	pool     *pgxpool.Pool
	owner    *pgx.Conn
	objects  *libraryObjects
	analyzer *libraryAnalyzer
	queue    *river.Client[pgx.Tx]
	request  func(method, path, body, role string) *httptest.ResponseRecorder
}

func newLibraryHarness(t *testing.T, renderer library.Renderer) libraryHarness {
	t.Helper()
	ctx := t.Context()
	cluster := testkit.StartPostgres(t)
	if err := store.MigrateUp(ctx, cluster.OwnerDSN); err != nil {
		t.Fatal(err)
	}
	owner, err := pgx.Connect(ctx, cluster.OwnerDSN)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = owner.Close(context.Background()) })
	for _, s := range []string{
		"INSERT INTO tenants (id,name) VALUES ('" + libraryTenant + "','Tenant A')",
		"INSERT INTO tenants (id,name) VALUES ('" + libraryOtherTenant + "','Tenant B')",
		"INSERT INTO users (id,tenant_id,email,name,role) VALUES ('" + libraryOtherLead + "','" + libraryOtherTenant + "','lead@b.test','Lead','lead')",
		"INSERT INTO users (id,tenant_id,email,name,role) VALUES ('" + libraryLead + "','" + libraryTenant + "','lead@a.test','Lead','lead')",
		"WITH m AS (INSERT INTO manufacturers (name) VALUES ('Synthetic') RETURNING id) INSERT INTO equipment_models (id,manufacturer_id,family,model_pattern,kind) SELECT '" + libraryModel + "', id, 'Synthetic', '.*', 'rooftop' FROM m",
	} {
		if _, err := owner.Exec(ctx, s); err != nil {
			t.Fatal(err)
		}
	}
	pool, err := store.OpenPool(ctx, cluster.AppDSN, 0, 4)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	objects := &libraryObjects{data: make(map[string][]byte)}
	analyzer := &libraryAnalyzer{}
	workers := river.NewWorkers()
	queue, err := river.NewClient(riverpgxv5.New(pool), &river.Config{Schema: store.RiverSchema,
		Workers: workers, Queues: map[string]river.QueueConfig{"ingest": {MaxWorkers: 2}, "embed": {MaxWorkers: 2}, "data": {MaxWorkers: 2}},
		FetchPollInterval: 10 * time.Millisecond, FetchCooldown: 5 * time.Millisecond, RetryPolicy: immediateLibraryRetry{},
	})
	if err != nil {
		t.Fatal(err)
	}
	repo := store.NewLibraryStore(pool, queue)
	if err := jobs.RegisterLibraryWorkers(workers, jobs.LibraryWorkers{Repository: repo, Objects: objects, Renderer: renderer, Analyzer: analyzer, Embedder: analyzer}); err != nil {
		t.Fatal(err)
	}
	tenant, _ := domain.ParseTenantID(libraryTenant)
	lead, _ := domain.ParseUserID(libraryLead)
	otherTenant, _ := domain.ParseTenantID(libraryOtherTenant)
	otherLead, _ := domain.ParseUserID(libraryOtherLead)
	mux := http.NewServeMux()
	web.RegisterLibrary(mux, app.NewLibrary(repo, objects), func(r *http.Request) (auth.Principal, error) {
		if r.Header.Get("Role") == "other-lead" {
			return auth.Principal{TenantID: otherTenant, UserID: otherLead, Role: auth.Lead}, nil
		}
		return auth.Principal{TenantID: tenant, UserID: lead, Role: auth.Role(r.Header.Get("Role"))}, nil
	})
	handler := web.Middleware(config.Config{}, slog.New(slog.DiscardHandler), mux)
	request := func(method, path, body, role string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(method, path, bytes.NewBufferString(body))
		req.Header.Set("Idempotency-Key", "0190a000-0000-7000-8000-00000000000f")
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Role", role)
		out := httptest.NewRecorder()
		handler.ServeHTTP(out, req)
		return out
	}
	return libraryHarness{cluster: cluster, pool: pool, owner: owner, objects: objects, analyzer: analyzer, queue: queue, request: request}
}

func TestLibraryRegistration(t *testing.T) {
	ctx := t.Context()
	h := newLibraryHarness(t, fixtureRenderer{})
	owner, objects, analyzer, queue, request := h.owner, h.objects, h.analyzer, h.queue, h.request
	analyzer.fail.Store(true)
	post := func(path, body, role string) *httptest.ResponseRecorder {
		return request(http.MethodPost, path, body, role)
	}
	good := testkit.SyntheticManual()
	bad := bytes.Clone(good)
	bad[len(bad)-2] ^= 1
	digest := sha256.Sum256(good)
	slotBody := fmt.Sprintf(`{"kind":"manual","bytes":%d,"content_type":"application/pdf","sha256":"%s"}`, len(good), hex.EncodeToString(digest[:]))
	if got := post("/v1/uploads", slotBody, "tech").Code; got != 403 {
		t.Fatalf("tech manual slot status = %d", got)
	}
	newSlot := func(data []byte) string {
		t.Helper()
		slot := post("/v1/uploads", slotBody, "lead")
		if slot.Code != 201 {
			t.Fatalf("create slot = %d %s", slot.Code, slot.Body)
		}
		var result struct{ Key string }
		if err := json.Unmarshal(slot.Body.Bytes(), &result); err != nil {
			t.Fatal(err)
		}
		if err := objects.Put(ctx, result.Key, "application/pdf", data); err != nil {
			t.Fatal(err)
		}
		return result.Key
	}
	register := func(id, key string) *httptest.ResponseRecorder {
		return post("/v1/documents", fmt.Sprintf(`{"id":"%s","key":"%s","title":"Manual","kind":"service","equipment_model_ids":["%s"]}`, id, key, libraryModel), "lead")
	}
	if failed := register(libraryDoc1, newSlot(bad)); failed.Code != 422 {
		t.Fatalf("wrong checksum registration = %d %s", failed.Code, failed.Body)
	}
	a, b := newSlot(good), newSlot(good)
	invalidLink := fmt.Sprintf(`{"id":%q,"key":%q,"title":"Manual","kind":"service","equipment_model_ids":[%q]}`, libraryDoc1, a, libraryOtherTenant)
	if invalid := post("/v1/documents", invalidLink, "lead"); invalid.Code != 422 {
		t.Fatalf("registration with a missing equipment model returned %d", invalid.Code)
	}
	var partial bool
	if err := owner.QueryRow(ctx, `SELECT EXISTS(SELECT FROM documents)
		OR EXISTS(SELECT FROM uploads WHERE key=$1 AND referenced_at IS NOT NULL)
		OR EXISTS(SELECT FROM river.river_job WHERE kind='ingest_document')
		OR EXISTS(SELECT FROM audit_log WHERE subject_type='document')`, a).Scan(&partial); err != nil || partial {
		t.Fatalf("failed registration left committed work=%t, err=%v", partial, err)
	}
	var wg sync.WaitGroup
	responses := make(chan *httptest.ResponseRecorder, 2)
	for id, key := range map[string]string{libraryDoc1: a, libraryDoc2: b} {
		wg.Go(func() { responses <- register(id, key) })
	}
	wg.Wait()
	created, duplicate := <-responses, <-responses
	if created.Code == http.StatusOK {
		created, duplicate = duplicate, created
	}
	if created.Code != http.StatusCreated || duplicate.Code != http.StatusOK {
		t.Fatalf("concurrent registrations returned %d and %d", created.Code, duplicate.Code)
	}
	var docs, tasks int
	if err := owner.QueryRow(ctx, "SELECT (SELECT count(*) FROM documents), (SELECT count(*) FROM river.river_job WHERE kind='ingest_document')").Scan(&docs, &tasks); err != nil || docs != 1 || tasks != 1 {
		t.Fatalf("registered documents %d, ingest jobs %d, error %v", docs, tasks, err)
	}
	var registeredID string
	if err := owner.QueryRow(ctx, "SELECT id::text FROM documents").Scan(&registeredID); err != nil {
		t.Fatal(err)
	}
	originalKey := a
	if registeredID == libraryDoc2 {
		originalKey = b
	}
	if replay := register(registeredID, originalKey); replay.Code != 200 {
		t.Fatalf("registration replay = %d %s", replay.Code, replay.Body)
	}
	assertRequestAudit(t, owner, libraryTenant, libraryLead, "document.upload", "document", registeredID, created)
	var secondModel string
	if err := owner.QueryRow(ctx, `INSERT INTO equipment_models(id,manufacturer_id,family,model_pattern,kind)
		SELECT uuidv7(),manufacturer_id,'Another synthetic family','.*','rooftop' FROM equipment_models WHERE id=$1
		RETURNING id::text`, libraryModel).Scan(&secondModel); err != nil {
		t.Fatal(err)
	}
	addModel := fmt.Sprintf(`{"id":%q,"key":%q,"title":"Manual","kind":"service","equipment_model_ids":[%q,%q]}`, registeredID, originalKey, libraryModel, secondModel)
	linked := post("/v1/documents", addModel, "lead")
	if linked.Code != 200 || post("/v1/documents", addModel, "lead").Code != 200 {
		t.Fatal("could not associate the existing manual with a second model")
	}
	assertRequestAudit(t, owner, libraryTenant, libraryLead, "document.models_linked", "document", registeredID, linked)
	var linkedModels []string
	if err := owner.QueryRow(ctx, `SELECT ARRAY(SELECT jsonb_array_elements_text(detail->'equipment_model_ids'))
		FROM audit_log WHERE action='document.models_linked' AND subject_id=$1`, registeredID).Scan(&linkedModels); err != nil || len(linkedModels) != 1 || linkedModels[0] != secondModel {
		t.Fatalf("audited equipment model changes=%v, want only the new association, err=%v", linkedModels, err)
	}
	if err := queue.Start(ctx); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		stop, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		if err := queue.Stop(stop); err != nil {
			t.Error(err)
		}
	})
	await := func(description string, condition func() bool) {
		t.Helper()
		deadline := time.Now().Add(30 * time.Second)
		for !condition() {
			if time.Now().After(deadline) {
				var state, detail string
				_ = owner.QueryRow(ctx, "SELECT status FROM documents WHERE id=$1", registeredID).Scan(&state)
				_ = owner.QueryRow(ctx, "SELECT coalesce(string_agg(kind || ':' || state || ':' || coalesce(errors::text,''), E'\\n' ORDER BY id), '') FROM river.river_job").Scan(&detail)
				t.Fatalf("timed out waiting for %s (document %s)\n%s", description, state, detail)
			}
			time.Sleep(25 * time.Millisecond)
		}
	}
	manualStatus := func(status string) bool {
		out := request(http.MethodGet, "/v1/documents/"+registeredID, "", "tech")
		var actual domain.Manual
		return out.Code == 200 && json.Unmarshal(out.Body.Bytes(), &actual) == nil && actual.Status == status
	}
	await("ready with gaps following five failed attempts", func() bool { return manualStatus("ready_with_gaps") })
	if analyzer.attempts.Load() != 5 {
		t.Fatalf("page attempts = %d, want 5", analyzer.attempts.Load())
	}
	analyzer.fail.Store(false)
	for range 2 {
		response := post("/v1/documents/"+registeredID+"/retry", "", "lead")
		if response.Code != 202 || !bytes.Contains(response.Body.Bytes(), []byte(registeredID)) {
			t.Fatalf("retry response = %d %s", response.Code, response.Body)
		}
	}
	await("ready after retry", func() bool { return manualStatus("ready") })
	var pageID string
	await("page embedding", func() bool {
		return owner.QueryRow(ctx, "SELECT id::text FROM pages WHERE embedding IS NOT NULL").Scan(&pageID) == nil
	})
	var fault string
	if err := owner.QueryRow(ctx, "SELECT code FROM fault_codes WHERE page_id=$1", pageID).Scan(&fault); err != nil || fault != "E33" {
		t.Fatalf("extracted fault = %q, %v", fault, err)
	}
	for _, path := range []string{"/v1/documents/" + registeredID, "/v1/library/pages/" + pageID} {
		if isolated := request(http.MethodGet, path, "", "other-lead"); isolated.Code != 404 {
			t.Fatalf("cross-tenant read %s = %d %s", path, isolated.Code, isolated.Body)
		}
	}
	page := request(http.MethodGet, "/v1/library/pages/"+pageID, "", "tech")
	if page.Code != 200 || !bytes.Contains(page.Body.Bytes(), []byte("http://example.test/page")) {
		t.Fatalf("page response = %d %s", page.Code, page.Body)
	}
	view := request(http.MethodGet, "/app/library/pages/"+pageID, "", "tech")
	if view.Code != 200 || !bytes.Contains(view.Body.Bytes(), []byte("Synthetic duct manual")) {
		t.Fatalf("signed-in browser viewer = %d %s", view.Code, view.Body)
	}
	if browser := request(http.MethodGet, "/admin/documents/"+registeredID, "", "lead"); browser.Code != 200 || !bytes.Contains(browser.Body.Bytes(), []byte("1 page processed")) {
		t.Fatalf("manual status view = %d %s", browser.Code, browser.Body)
	}
	deleted := request(http.MethodDelete, "/v1/documents/"+registeredID, "", "lead")
	if deleted.Code != 204 {
		t.Fatalf("delete = %d %s", deleted.Code, deleted.Body)
	}
	assertRequestAudit(t, owner, libraryTenant, libraryLead, "document.delete", "document", registeredID, deleted)
	await("deletion waits for archive", func() bool {
		var state string
		return owner.QueryRow(ctx, `SELECT state::text FROM river.river_job WHERE kind='delete_document_objects'`).Scan(&state) == nil && state == "scheduled"
	})
	if _, err := objects.Head(ctx, originalKey); err != nil {
		t.Fatalf("removed primary without a verified archive: %v", err)
	}

	for scope, want := range map[string]int{libraryTenant: 3, libraryOtherTenant: 0} {
		var visible int
		err := store.WithTenantTx(ctx, h.pool, scope, func(tx pgx.Tx) error {
			return tx.QueryRow(ctx, `SELECT count(*) FROM audit_log WHERE subject_type='document' AND subject_id=$1`, registeredID).Scan(&visible)
		})
		if err != nil || visible != want {
			t.Fatalf("document audit rows for tenant %s=%d, want %d, err=%v", scope, visible, want, err)
		}
	}
	backupDSN := enableArchiveOperator(t, h.cluster, owner)
	operator := newArchiveFixture(t, objects, false)
	if count, err := store.ArchiveOriginals(ctx, backupDSN, 10, operator.Copy); err != nil || count != 1 {
		t.Fatalf("archive original PDF = %d, %v", count, err)
	}
	var cleanupJob int64
	var scheduledAt time.Time
	if err := owner.QueryRow(ctx, `SELECT id,scheduled_at FROM river.river_job WHERE kind='delete_document_objects'`).Scan(&cleanupJob, &scheduledAt); err != nil {
		t.Fatal(err)
	}
	runSQL(t, ctx, owner, `UPDATE source_archives SET released_at=verified_at,
		requested_at=now()-interval '6 days' WHERE source_key=$1`, originalKey)
	if _, err := queue.JobRetry(ctx, cleanupJob); err != nil {
		t.Fatal(err)
	}
	await("late manual cleanup requires a fresh archive", func() bool {
		var state string
		var next time.Time
		if err := owner.QueryRow(ctx, `SELECT state::text,scheduled_at FROM river.river_job WHERE id=$1`, cleanupJob).Scan(&state, &next); err != nil {
			t.Fatal(err)
		}
		if state == "completed" {
			t.Fatal("stale released receipt let manual cleanup delete a still-present original")
		}
		return state == "scheduled" && next.After(scheduledAt)
	})
	if _, err := objects.Head(ctx, originalKey); err != nil {
		t.Fatalf("manual original missing before a fresh receipt: %v", err)
	}
	if count, err := store.ArchiveOriginals(ctx, backupDSN, 10, operator.Copy); err != nil || count != 1 {
		t.Fatalf("renew late manual release = %d, %v", count, err)
	}
	if _, err := queue.JobRetry(ctx, cleanupJob); err != nil {
		t.Fatal(err)
	}
	await("source and rendered page purge", func() bool {
		_, sourceErr := objects.Head(ctx, originalKey)
		_, pageErr := objects.Head(ctx, domain.PageImageKey(libraryTenant, registeredID, 1))
		return errors.Is(sourceErr, blob.ErrNotFound) && errors.Is(pageErr, blob.ErrNotFound)
	})
	if deleted := request(http.MethodGet, "/v1/library/pages/"+pageID, "", "tech"); deleted.Code != 404 {
		t.Fatalf("deleted citation = %d %s", deleted.Code, deleted.Body)
	}

}

type libraryObjects struct {
	mu   sync.Mutex
	data map[string][]byte
}

func (*libraryObjects) PresignPut(context.Context, string, blob.PutSpec, time.Duration) (blob.SignedPut, error) {
	return blob.SignedPut{URL: "http://example.test/upload", Headers: map[string]string{}}, nil
}
func (*libraryObjects) PresignGet(context.Context, string, time.Duration) (string, error) {
	return "http://example.test/page", nil
}
func (o *libraryObjects) Head(_ context.Context, key string) (blob.Object, error) {
	o.mu.Lock()
	defer o.mu.Unlock()
	data, ok := o.data[key]
	if !ok {
		return blob.Object{}, blob.ErrNotFound
	}
	return blob.Object{ContentType: "application/pdf", Bytes: int64(len(data))}, nil
}
func (o *libraryObjects) Get(_ context.Context, key string) (io.ReadCloser, error) {
	o.mu.Lock()
	defer o.mu.Unlock()
	data, ok := o.data[key]
	if !ok {
		return nil, blob.ErrNotFound
	}
	return io.NopCloser(bytes.NewReader(data)), nil
}
func (o *libraryObjects) Put(_ context.Context, key, contentType string, data []byte) error {
	o.mu.Lock()
	defer o.mu.Unlock()
	o.data[key] = bytes.Clone(data)
	return nil
}
func (o *libraryObjects) Delete(_ context.Context, key string) error {
	o.mu.Lock()
	defer o.mu.Unlock()
	delete(o.data, key)
	return nil
}

// The worker test exercises the River state machine with deterministic PDF
// outputs. PDFium renders the same fixture separately in TestPDFiumRendersSyntheticManual.
type fixtureRenderer struct{}

func (fixtureRenderer) Count(_ context.Context, r io.ReadSeeker, _ int64) (int, error) {
	var magic [5]byte
	if _, err := io.ReadFull(r, magic[:]); err != nil {
		return 0, err
	}
	if string(magic[:]) != "%PDF-" {
		return 0, library.ErrInvalidPDF
	}
	return 1, nil
}
func (fixtureRenderer) Render(context.Context, io.ReadSeeker, int64, int) (library.RenderedPage, error) {
	var imageData bytes.Buffer
	if err := png.Encode(&imageData, image.NewRGBA(image.Rect(0, 0, 4, 4))); err != nil {
		return library.RenderedPage{}, err
	}
	return library.RenderedPage{Text: "Synthetic duct manual", PNG: imageData.Bytes()}, nil
}

type libraryAnalyzer struct {
	fail     atomic.Bool
	attempts atomic.Int32
}

func (a *libraryAnalyzer) Analyze(_ context.Context, text string, png []byte, _ llm.ReserveManualCall) (llm.ManualAnalysis, error) {
	a.attempts.Add(1)
	if a.fail.Load() {
		return llm.ManualAnalysis{}, errors.New("simulated provider outage")
	}
	if len(png) == 0 {
		return llm.ManualAnalysis{}, errors.New("missing rendered image")
	}
	return llm.ManualAnalysis{Text: text, TextSource: "pdf", Kind: "fault_table",
		Warnings: []string{}, Faults: []llm.ManualFault{{Code: "E33", Meaning: "test fault", ProbableCauses: []string{"test cause"}}}}, nil
}
func (*libraryAnalyzer) Embed(_ context.Context, _, _ string) ([]float32, error) {
	vector := make([]float32, 1024)
	vector[0] = 1
	return vector, nil
}

type immediateLibraryRetry struct{}

func (immediateLibraryRetry) NextRetry(*rivertype.JobRow) time.Time { return time.Now() }
