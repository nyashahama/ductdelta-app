package store_test

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/testkit"
)

func TestLibraryDocumentLimit(t *testing.T) {
	h := newLibraryHarness(t, fixtureRenderer{})
	first := h.uploadManual(t, "lead", quotaPDF(1))
	second := h.uploadManual(t, "lead", quotaPDF(2))
	freed := h.seedLibrary(t, 1999, 0)

	registrations := make(chan *httptest.ResponseRecorder, 2)
	var wg sync.WaitGroup
	wg.Go(func() { registrations <- h.registerManual(libraryDoc1, first, libraryModel, "lead") })
	wg.Go(func() { registrations <- h.registerManual(libraryDoc2, second, libraryModel, "lead") })
	wg.Wait()
	accepted, rejected := <-registrations, <-registrations
	if rejected.Code == http.StatusCreated {
		accepted, rejected = rejected, accepted
	}
	if accepted.Code != http.StatusCreated {
		t.Fatalf("no registration succeeded: %d %s; %d %s", accepted.Code, accepted.Body, rejected.Code, rejected.Body)
	}
	requireLibraryLimit(t, rejected)
	requireLibraryLimit(t, h.manualSlot("lead", quotaPDF(3)))

	var doc domain.Manual
	if err := json.Unmarshal(accepted.Body.Bytes(), &doc); err != nil {
		t.Fatal(err)
	}
	acceptedKey, acceptedPDF, rejectedID, rejectedKey := first, quotaPDF(1), libraryDoc2, second
	if doc.ID == libraryDoc2 {
		acceptedKey, acceptedPDF, rejectedID, rejectedKey = second, quotaPDF(2), libraryDoc1, first
	}
	if replay := h.registerManual(doc.ID, acceptedKey, libraryModel, "lead"); replay.Code != http.StatusOK {
		t.Fatalf("acknowledged registration replay = %d %s", replay.Code, replay.Body)
	}

	var extraModel string
	if err := h.owner.QueryRow(t.Context(), `INSERT INTO equipment_models(id,manufacturer_id,family,model_pattern,kind)
		SELECT uuidv7(),manufacturer_id,'Extra synthetic model','.*','rooftop' FROM equipment_models WHERE id=$1 RETURNING id::text`,
		libraryModel).Scan(&extraModel); err != nil {
		t.Fatal(err)
	}
	matchingKey := h.uploadManual(t, "lead", acceptedPDF)
	linked := h.registerManual(rejectedID, matchingKey, extraModel, "lead")
	if linked.Code != http.StatusOK || !strings.Contains(linked.Body.String(), extraModel) {
		t.Fatalf("duplicate registration with extra model = %d %s", linked.Code, linked.Body)
	}

	otherKey := h.uploadManual(t, "other-lead", quotaPDF(3))
	if out := h.registerManual("0190a000-0000-7000-8000-000000000012", otherKey, libraryModel, "other-lead"); out.Code != http.StatusCreated {
		t.Fatalf("another tenant's registration = %d %s", out.Code, out.Body)
	}
	h.deleteManual(t, freed)
	if restored := h.registerManual(rejectedID, rejectedKey, libraryModel, "lead"); restored.Code != http.StatusCreated {
		t.Fatalf("registration after deletion = %d %s", restored.Code, restored.Body)
	}
}

func TestLibraryPageLimit(t *testing.T) {
	renderer := &competingPDFCounts{started: make(chan struct{})}
	h := newLibraryHarness(t, renderer)
	first := h.uploadManual(t, "lead", quotaPDF(1))
	second := h.uploadManual(t, "lead", quotaPDF(2))
	third := h.uploadManual(t, "lead", quotaPDF(3))
	freed := h.seedLibrary(t, 250, 499999)
	if out := h.registerManual(libraryDoc1, first, libraryModel, "lead"); out.Code != http.StatusCreated {
		t.Fatalf("first registration with space for one page = %d %s", out.Code, out.Body)
	}
	if out := h.registerManual(libraryDoc2, second, libraryModel, "lead"); out.Code != http.StatusCreated {
		t.Fatalf("second registration before page counts known = %d %s", out.Code, out.Body)
	}

	ctx := t.Context()
	if err := h.queue.Start(ctx); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		stop, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		if err := h.queue.Stop(stop); err != nil {
			t.Error(err)
		}
	})

	var winner, failed domain.Manual
	for deadline := time.Now().Add(5 * time.Second); time.Now().Before(deadline); time.Sleep(10 * time.Millisecond) {
		for _, id := range []string{libraryDoc1, libraryDoc2} {
			doc := h.readManual(t, id)
			switch doc.Status {
			case "failed":
				failed = doc
			case "ready":
				winner = doc
			}
		}
		if failed.ID != "" && winner.ID != "" {
			break
		}
	}
	if winner.ID == "" || failed.ID == "" || failed.FailureReason == nil || !strings.Contains(strings.ToLower(*failed.FailureReason), "contact support") {
		t.Fatalf("expected one accepted and one capacity failure, got %s=%s %s=%s", libraryDoc1,
			h.readManual(t, libraryDoc1).Status, libraryDoc2, h.readManual(t, libraryDoc2).Status)
	}
	var pageJobs, pages int
	if err := h.owner.QueryRow(ctx, `SELECT (SELECT count(*) FROM pages WHERE document_id=$1),
		(SELECT count(*) FROM river.river_job WHERE kind='process_page' AND args->>'document_id'=$1::uuid::text)`, failed.ID).Scan(&pages, &pageJobs); err != nil {
		t.Fatal(err)
	}
	if pages != 0 || pageJobs != 0 || failed.PageCount != nil {
		t.Fatalf("capacity failure committed pages=%d jobs=%d page_count=%v", pages, pageJobs, failed.PageCount)
	}

	requireLibraryLimit(t, h.manualSlot("lead", quotaPDF(4)))
	requireLibraryLimit(t, h.registerManual("0190a000-0000-7000-8000-000000000013", third, libraryModel, "lead"))
	if out := h.request(http.MethodGet, "/admin/documents/"+failed.ID, "", "lead"); out.Code != http.StatusOK ||
		!strings.Contains(strings.ToLower(out.Body.String()), "contact support") {
		t.Fatalf("operator progress view = %d %s", out.Code, out.Body)
	}

	retryPath := "/v1/documents/" + failed.ID + "/retry"
	requireLibraryLimit(t, h.request(http.MethodPost, retryPath, "", "lead"))

	h.deleteManual(t, freed)
	if retry := h.request(http.MethodPost, retryPath, "", "lead"); retry.Code != http.StatusAccepted {
		t.Fatalf("retry after freeing pages = %d %s", retry.Code, retry.Body)
	}
	for deadline := time.Now().Add(5 * time.Second); time.Now().Before(deadline); time.Sleep(10 * time.Millisecond) {
		if doc := h.readManual(t, failed.ID); doc.Status == "ready" && doc.PagesDone == 1 {
			return
		}
	}
	t.Fatalf("retry did not finish: %+v", h.readManual(t, failed.ID))
}

// Let both workers reach page counting before either can reserve capacity.
type competingPDFCounts struct {
	fixtureRenderer
	arrivals atomic.Int32
	started  chan struct{}
}

func (r *competingPDFCounts) Count(ctx context.Context, file io.ReadSeeker, size int64) (int, error) {
	if r.arrivals.Add(1) == 2 {
		close(r.started)
	}
	select {
	case <-r.started:
		return r.fixtureRenderer.Count(ctx, file, size)
	case <-ctx.Done():
		return 0, ctx.Err()
	}
}

func quotaPDF(suffix byte) []byte {
	return append(bytes.Clone(testkit.SyntheticManual()), suffix)
}

func (h libraryHarness) seedLibrary(t *testing.T, docs, pages int) string {
	t.Helper()
	var lastID string
	if err := h.owner.QueryRow(t.Context(), `WITH seed AS (
		SELECT n, 't/' || $1::uuid::text || '/uploads/' || uuidv7() AS key, sha256(n::text::bytea) AS digest
		FROM generate_series(1, $3::integer) AS n
	), objects AS (
		INSERT INTO uploads (key, tenant_id, kind, content_type, bytes, sha256, uploaded_by, referenced_at)
		SELECT key, $1, 'manual', 'application/pdf', 1, digest, $2, now() FROM seed RETURNING key
	), documents_seed AS (
		INSERT INTO documents (id, tenant_id, title, kind, blob_key, sha256, uploaded_by, status, page_count)
		SELECT uuidv7(), $1, 'Seed manual', 'service', o.key, s.digest, $2,
			CASE WHEN $4 > 0 THEN 'ready' ELSE 'uploaded' END,
			CASE WHEN $4 > 0 THEN LEAST(2000, GREATEST(1, $4 - 2000*(s.n-1))) END
		FROM objects o JOIN seed s USING (key) RETURNING id
	) SELECT id::text FROM documents_seed ORDER BY id DESC LIMIT 1`, libraryTenant, libraryLead, docs, pages).Scan(&lastID); err != nil {
		t.Fatal(err)
	}
	return lastID
}

func (h libraryHarness) manualSlot(role string, pdf []byte) *httptest.ResponseRecorder {
	digest := sha256.Sum256(pdf)
	return h.request(http.MethodPost, "/v1/uploads", fmt.Sprintf(`{"kind":"manual","bytes":%d,"content_type":"application/pdf","sha256":"%x"}`, len(pdf), digest), role)
}

func (h libraryHarness) uploadManual(t *testing.T, role string, pdf []byte) string {
	t.Helper()
	out := h.manualSlot(role, pdf)
	if out.Code != http.StatusCreated {
		t.Fatalf("upload slot = %d %s", out.Code, out.Body)
	}
	var result struct{ Key string }
	if err := json.Unmarshal(out.Body.Bytes(), &result); err != nil {
		t.Fatal(err)
	}
	if err := h.objects.Put(t.Context(), result.Key, "application/pdf", pdf); err != nil {
		t.Fatal(err)
	}
	return result.Key
}

func (h libraryHarness) registerManual(id, key, model, role string) *httptest.ResponseRecorder {
	return h.request(http.MethodPost, "/v1/documents", fmt.Sprintf(`{"id":%q,"key":%q,"title":"Manual","kind":"service","equipment_model_ids":[%q]}`, id, key, model), role)
}

func (h libraryHarness) readManual(t *testing.T, id string) domain.Manual {
	t.Helper()
	out := h.request(http.MethodGet, "/v1/documents/"+id, "", "lead")
	var doc domain.Manual
	if err := json.Unmarshal(out.Body.Bytes(), &doc); err != nil || out.Code != http.StatusOK {
		t.Fatalf("manual = %d %s, err=%v", out.Code, out.Body, err)
	}
	return doc
}

func (h libraryHarness) deleteManual(t *testing.T, id string) {
	t.Helper()
	if out := h.request(http.MethodDelete, "/v1/documents/"+id, "", "lead"); out.Code != http.StatusNoContent {
		t.Fatalf("delete = %d %s", out.Code, out.Body)
	}
}

func requireLibraryLimit(t *testing.T, out *httptest.ResponseRecorder) {
	t.Helper()
	var problem struct {
		Code, Detail string
	}
	if err := json.Unmarshal(out.Body.Bytes(), &problem); err != nil || out.Code != http.StatusRequestEntityTooLarge ||
		problem.Code != "too_large" || !strings.Contains(strings.ToLower(problem.Detail), "contact support") {
		t.Fatalf("capacity response = %d %s, err=%v", out.Code, out.Body, err)
	}
}
