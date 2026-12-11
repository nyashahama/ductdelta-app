package web

import (
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/nyashahama/ductdelta-app/internal/observe"
)

func TestMetricsOnlyExposeRoutePatterns(t *testing.T) {
	mux := NewMux(nil)
	mux.HandleFunc("GET /v1/metrics-fixture/{id}", func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(http.StatusNoContent) })
	h := Middleware(middlewareConfig(), slog.New(slog.DiscardHandler), mux)
	h.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest("GET", "/v1/metrics-fixture/private-tenant-value", nil))
	w := httptest.NewRecorder()
	observe.Handler().ServeHTTP(w, httptest.NewRequest("GET", "/metrics", nil))
	body := w.Body.String()
	if w.Code != 200 || !strings.Contains(body, "ductdelta_http_requests_total") || !strings.Contains(body, `route="/v1/metrics-fixture/{id}"`) || strings.Contains(body, "private-tenant-value") {
		t.Fatalf("unexpected scrape status=%d", w.Code)
	}
	public := httptest.NewRecorder()
	h.ServeHTTP(public, httptest.NewRequest("GET", "/metrics", nil))
	if public.Code != 404 {
		t.Fatal(public.Code, public.Body.String())
	}
}
