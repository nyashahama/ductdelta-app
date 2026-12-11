package web

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/nyashahama/ductdelta-app/internal/app"
	"github.com/nyashahama/ductdelta-app/internal/auth"
	"github.com/nyashahama/ductdelta-app/internal/domain"
)

type searchReader struct {
	tenant domain.TenantID
	req    domain.SearchRequest
}

func (f *searchReader) Search(_ context.Context, tenant domain.TenantID, req domain.SearchRequest) (domain.SearchResult, error) {
	f.tenant = tenant
	f.req = req
	return domain.SearchResult{Hits: []domain.PageHit{{Title: "Synthetic compressor manual", PageNumber: 5, Snippet: "Terminal reference", PageID: domain.PageID(uuid.New()), DocumentID: domain.DocumentID(uuid.New())}}, Parts: []domain.PartMatch{}, FaultCodes: []domain.FaultMatch{}}, nil
}

func TestLibrarySearchServesJSONAndCitableHTML(t *testing.T) {
	tenant := domain.TenantID(uuid.New())
	principal := auth.Principal{TenantID: tenant, UserID: domain.UserID(uuid.New()), Role: auth.Tech}
	find := &searchReader{}
	mux := NewMux(nil)
	RegisterSearch(mux, &app.ManualSearch{Reader: find}, func(*http.Request) (auth.Principal, error) { return principal, nil })
	for _, prefix := range []string{"/app/library", "/v1/library/search"} {
		r := httptest.NewRequest("GET", prefix+"?q=E33&kind=wiring", nil)
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, r)
		if w.Code != 200 || find.tenant != tenant || find.req.Query != "E33" || len(find.req.Kinds) != 1 {
			t.Fatal(w.Code, w.Body)
		}
		if prefix == "/app/library" {
			if !strings.Contains(w.Body.String(), `hx-swap="outerHTML"`) || !strings.Contains(w.Body.String(), `href="/app/library">Library`) || !strings.Contains(w.Body.String(), "/app/library/pages/") || !strings.Contains(w.Body.String(), "Synthetic compressor manual") {
				t.Fatal(w.Body)
			}
		} else {
			var body domain.SearchResult
			if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil || len(body.Hits) != 1 || body.FaultCodes == nil {
				t.Fatal(w.Body, err)
			}
		}
	}
	w := httptest.NewRecorder()
	mux.ServeHTTP(w, httptest.NewRequest("GET", "/v1/library/prefetch?asset_ids=invalid", nil))
	if w.Code != 400 && w.Code != 422 {
		t.Fatal(w.Code, w.Body)
	}
}
