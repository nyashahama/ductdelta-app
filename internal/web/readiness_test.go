package web

import (
	"context"
	"errors"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestReadinessTracksDatabaseIndependentlyOfLiveness(t *testing.T) {
	var dependency error = errors.New("connection contains private details")
	mux := NewMux(func(ctx context.Context) error {
		if _, set := ctx.Deadline(); !set {
			t.Error("unbounded readiness query")
		}
		return dependency
	})
	for _, tc := range []struct {
		path   string
		status int
	}{{"/readyz", 503}, {"/healthz", 200}, {"/readyz", 200}} {
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, httptest.NewRequest("GET", tc.path, nil))
		if w.Code != tc.status || strings.Contains(w.Body.String(), "private") {
			t.Fatalf("%s %d %s", tc.path, w.Code, w.Body)
		}
		if tc.path == "/healthz" {
			dependency = nil
		}
	}
}
