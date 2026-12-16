package web

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/nyashahama/ductdelta-app/internal/auth"
	"github.com/nyashahama/ductdelta-app/internal/domain"
)

type manualPagesFixture struct {
	docs   []domain.Manual
	page   domain.ManualPage
	cursor string
	model  string
	next   *string
}

func (f *manualPagesFixture) Documents(_ context.Context, _ auth.Principal, filter domain.ManualFilter) (domain.ManualList, error) {
	f.cursor = filter.BeforeID
	f.model = filter.Model
	return domain.ManualList{Items: f.docs, NextCursor: f.next}, nil
}
func (f *manualPagesFixture) Document(_ context.Context, _ auth.Principal, _ domain.DocumentID) (domain.Manual, error) {
	return f.docs[0], nil
}
func (f *manualPagesFixture) Page(_ context.Context, _ auth.Principal, _ domain.PageID) (domain.ManualPage, error) {
	return f.page, nil
}

func TestManualCoverageKeepsTheLinkedFamilyOnRefreshAndNextPage(t *testing.T) {
	const model = "01999724-7596-7707-8a20-fd53f31d5ca1"
	const cursor = "01999724-7596-7707-8a20-fd53f31d5ca2"
	next := "01999724-7596-7707-8a20-fd53f31d5ca3"
	fixture := &manualPagesFixture{docs: []domain.Manual{{ID: next, Title: "AR-48 Rev B", Kind: "service", Status: "processing"}}, next: &next}
	mux := http.NewServeMux()
	tenant, _ := domain.ParseTenantID(model)
	user, _ := domain.ParseUserID(cursor)
	registerLibraryPages(mux, fixture, func(*http.Request) (auth.Principal, error) {
		return auth.Principal{TenantID: tenant, UserID: user, Role: auth.Lead}, nil
	}, nil)
	for _, fragment := range []bool{false, true} {
		req := httptest.NewRequest(http.MethodGet, "/admin/documents?cursor="+cursor+"&equipment_model_id="+model, nil)
		if fragment {
			req.Header.Set("HX-Request", "true")
			req.Header.Set("HX-Target", "manual-list")
		}
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, req)
		body := w.Body.String()
		if w.Code != 200 || fixture.model != model || fixture.cursor != cursor {
			t.Fatalf("filtered request returned %d for model %q and cursor %q", w.Code, fixture.model, fixture.cursor)
		}
		for _, want := range []string{`hx-get="/admin/documents?cursor=` + cursor + `&amp;equipment_model_id=` + model + `"`,
			`href="/admin/documents?cursor=` + next + `&amp;equipment_model_id=` + model + `"`, "AR-48 Rev B", "service"} {
			if !strings.Contains(body, want) {
				t.Fatalf("missing %q in %s", want, body)
			}
		}
	}
	w := httptest.NewRecorder()
	mux.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/admin/documents?equipment_model_id=bad", nil))
	if w.Code < 400 || w.Code >= 500 {
		t.Fatalf("bad family widened the search: %d", w.Code)
	}
}

func TestManualListPollsOnlyWhileVisibleIngestionIsPending(t *testing.T) {
	const id = "01999724-7596-7707-8a20-fd53f31d5ca1"
	user, _ := domain.ParseUserID(id)
	tenant, _ := domain.ParseTenantID(id)
	session, _ := domain.ParseAuthSessionID(id)
	credentials, err := auth.NewCredentials([]byte(strings.Repeat("x", 32)))
	if err != nil {
		t.Fatal(err)
	}
	fixture := &manualPagesFixture{docs: []domain.Manual{{ID: id, Title: "Synthetic manual", Status: "ready"}, {ID: "01999724-7596-7707-8a20-fd53f31d5ca2", Title: "Next manual", Status: "uploaded"}}}
	role := auth.Lead
	mux := http.NewServeMux()
	registerLibraryPages(mux, fixture, func(*http.Request) (auth.Principal, error) {
		return auth.Principal{TenantID: tenant, UserID: user, SessionID: session, Role: role}, nil
	}, credentials)
	request := func(fragment bool) *httptest.ResponseRecorder {
		r := httptest.NewRequest(http.MethodGet, "/admin/documents?cursor="+id, nil)
		if fragment {
			r.Header.Set("HX-Request", "true")
			r.Header.Set("HX-Target", "manual-list")
		}
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, r)
		return w
	}
	initial := request(false)
	endpoint := `hx-get="/admin/documents?cursor=` + id + `"`
	if initial.Code != 200 || fixture.cursor != id || !strings.Contains(initial.Body.String(), endpoint) || !strings.Contains(initial.Body.String(), `src="/static/htmx.min.js"`) {
		t.Fatalf("initial pending list status=%d cursor=%q, HTML=%s", initial.Code, fixture.cursor, initial.Body)
	}
	fixture.docs[1].Status = "processing"
	poll := request(true)
	if poll.Code != 200 || strings.Contains(poll.Body.String(), "<!doctype") || !strings.Contains(poll.Body.String(), `id="manual-list"`) ||
		!strings.Contains(poll.Body.String(), `hx-trigger="every 5s"`) || !strings.Contains(poll.Body.String(), "processing") {
		t.Fatalf("pending poll=%d %s", poll.Code, poll.Body)
	}
	fixture.docs[1].Status = "ready_with_gaps"
	poll = request(true)
	if poll.Code != 200 || !strings.Contains(poll.Body.String(), "Ready with gaps") || strings.Contains(poll.Body.String(), "hx-trigger") {
		t.Fatalf("terminal poll=%d %s", poll.Code, poll.Body)
	}
	role = auth.Tech
	if got := request(true); got.Code != http.StatusForbidden {
		t.Fatalf("tech poll status=%d", got.Code)
	}
}

func TestManualPageProofEscapesUntrustedEvidence(t *testing.T) {
	const id = "01999724-7596-7707-8a20-fd53f31d5ca1"
	user, _ := domain.ParseUserID(id)
	tenant, _ := domain.ParseTenantID(id)
	fixture := &manualPagesFixture{page: domain.ManualPage{DocumentTitle: "<img onerror=alert(1)>", Warnings: []string{"<script>unsafe</script>"},
		Text: "<strong>untrusted</strong>", ImageURL: "javascript:alert(1)", Number: 2}}
	mux := http.NewServeMux()
	registerLibraryPages(mux, fixture, func(*http.Request) (auth.Principal, error) {
		return auth.Principal{TenantID: tenant, UserID: user, Role: auth.Tech}, nil
	}, nil)
	w := httptest.NewRecorder()
	mux.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/app/library/pages/"+id, nil))
	html := w.Body.String()
	if w.Code != 200 || !strings.Contains(html, "&lt;strong&gt;untrusted&lt;/strong&gt;") ||
		strings.Contains(html, "<script>unsafe") || strings.Contains(html, "javascript:") || strings.Contains(html, "<img onerror") {
		t.Fatalf("unsafe page response %d %s", w.Code, html)
	}
}
