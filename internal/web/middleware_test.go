package web

import (
	"bytes"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"strings"
	"testing"
	"time"

	"github.com/nyashahama/ductdelta-app/internal/config"
	"github.com/nyashahama/ductdelta-app/internal/domain"
)

func middlewareConfig() config.Config {
	return config.Config{BaseURL: "https://app.example.test", MinMobileAppVersion: "1.10.0", TrustedProxyCIDRs: []netip.Prefix{netip.MustParsePrefix("10.0.0.0/8")}}
}

func TestResolvedIPUsesNearestUntrustedHop(t *testing.T) {
	for _, tc := range []struct{ peer, xff, fly, want string }{
		{"192.0.2.7:123", "192.0.2.1", "192.0.2.2", "192.0.2.7"},
		{"10.0.1.2:123", "198.51.100.11, 192.0.2.7, 10.0.5.6", "", "192.0.2.7"},
		{"10.0.1.2:123", "192.0.2.1", "2001:db8::1", "2001:db8::1"},
		{"10.0.1.2:123", "192.0.2.1, broken", "", "10.0.1.2"},
	} {
		r := httptest.NewRequest("GET", "/app/jobs", nil)
		r.RemoteAddr = tc.peer
		r.Header.Set("X-Forwarded-For", tc.xff)
		r.Header.Set("Fly-Client-IP", tc.fly)
		var got string
		h := Middleware(middlewareConfig(), slog.New(slog.DiscardHandler), http.HandlerFunc(func(_ http.ResponseWriter, r *http.Request) { got = resolvedIP(r).String() }))
		h.ServeHTTP(httptest.NewRecorder(), r)
		if got != tc.want {
			t.Errorf("%+v resolved %s", tc, got)
		}
	}
}

func TestMiddlewareRejectsOldVersionAndProtectsHTML(t *testing.T) {
	h := Middleware(middlewareConfig(), slog.New(slog.DiscardHandler), http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(204) }))
	for _, tc := range []struct {
		path, version string
		want          int
	}{
		{"/v1/jobs", "1.9.9", 426}, {"/v1/jobs", "1.10.0-rc1", 426}, {"/v1/jobs", "1.10.0", 204}, {"/v1/jobs", "no", 400}, {"/app/jobs", "0.1.0", 204},
	} {
		r := httptest.NewRequest("GET", tc.path, nil)
		r.Header.Set("X-App-Version", tc.version)
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		if w.Code != tc.want {
			t.Errorf("%+v got %d", tc, w.Code)
		}
		if w.Header().Get("Strict-Transport-Security") == "" || w.Header().Get("X-Frame-Options") != "DENY" || w.Header().Get("X-Request-ID") == "" {
			t.Fatal(w.Header())
		}
		if tc.path == "/app/jobs" && !strings.Contains(w.Header().Get("Content-Security-Policy"), "frame-ancestors 'none'") {
			t.Fatal(w.Header())
		}
	}
}

func TestPanicAndProblemsRedactPrivateErrors(t *testing.T) {
	var log bytes.Buffer
	h := Middleware(middlewareConfig(), slog.New(slog.NewJSONHandler(&log, nil)), http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/v1/panic" {
			panic("private body")
		}
		WriteProblem(w, r, errors.New("private body"))
	}))
	for _, path := range []string{"/v1/panic", "/v1/user-private-id"} {
		r := httptest.NewRequest("GET", path, nil)
		r.Header.Set("X-Request-ID", "pilot-1")
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		if w.Code != 500 || w.Header().Get("Content-Type") != "application/problem+json" || !strings.Contains(w.Body.String(), "pilot-1") || strings.Contains(w.Body.String(), "private body") {
			t.Fatal(w.Code, w.Body)
		}
	}
	if strings.Contains(log.String(), "user-private-id") || strings.Contains(log.String(), "private body") {
		t.Fatal("log contains raw path or payload")
	}
}

func TestProblemExtensionFields(t *testing.T) {
	for _, tc := range []struct {
		err    error
		status int
		part   string
	}{
		{&domain.ValidationError{Fields: []domain.FieldError{{Field: "unit", Message: "unsupported"}}}, 422, `"field":"unit"`},
		{fmt.Errorf("db update: %w", &domain.VersionMismatchError{Current: 3}), 412, `"current":3`},
		{&domain.RateLimitError{RetryAfter: 1500 * time.Millisecond}, 429, `"rate_limited"`},
		{domain.ErrUploadNotFound, 404, `"code":"not_found"`},
		{&domain.DegradedError{DegradedFeatures: []string{"brain"}}, 503, `"degraded_features":["brain"]`},
	} {
		w := httptest.NewRecorder()
		WriteProblem(w, httptest.NewRequest("GET", "/v1/test", nil), tc.err)
		if w.Code != tc.status || !strings.Contains(w.Body.String(), tc.part) {
			t.Fatalf("%v => %d %s", tc.err, w.Code, w.Body)
		}
		if tc.status == 429 && w.Header().Get("Retry-After") != "2" {
			t.Fatal(w.Header())
		}
	}
}

func TestBodyLimitsAllowLargerSyncEnvelopes(t *testing.T) {
	h := Middleware(middlewareConfig(), slog.New(slog.DiscardHandler), http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if _, err := io.Copy(io.Discard, r.Body); err != nil {
			WriteProblem(w, r, err)
			return
		}
		w.WriteHeader(204)
	}))
	for _, tc := range []struct {
		path         string
		size, status int
	}{{"/v1/jobs", 1<<20 + 1, 413}, {"/v1/sync", 1<<20 + 1, 204}, {"/v1/sync", 2<<20 + 1, 413}} {
		w := httptest.NewRecorder()
		h.ServeHTTP(w, httptest.NewRequest("POST", tc.path, bytes.NewReader(make([]byte, tc.size))))
		if w.Code != tc.status {
			t.Fatalf("%s %d=>%d", tc.path, tc.size, w.Code)
		}
	}
}
