// Package web is the HTTP layer: routing, request decoding, error mapping, SSE
// streams, the /v1 API and the server-rendered pages. Handlers parse and
// authorize, then call internal/app services; they hold no business rules.
package web

import (
	"context"
	"io"
	"net/http"
	"time"
)

// NewMux registers the process and database probes.
func NewMux(ready func(context.Context) error) *http.ServeMux {
	mux := http.NewServeMux()
	registerStatic(mux)
	mux.HandleFunc("GET /healthz", healthz)
	mux.HandleFunc("GET /readyz", func(w http.ResponseWriter, r *http.Request) {
		ctx, cancel := context.WithTimeout(r.Context(), 2*time.Second)
		defer cancel()
		w.Header().Set("Cache-Control", "no-store")
		if ready == nil || ready(ctx) != nil {
			http.Error(w, "not ready", http.StatusServiceUnavailable)
			return
		}
		healthz(w, r)
	})
	return mux
}

// healthz reports that the process is alive.
func healthz(w http.ResponseWriter, _ *http.Request) {
	w.Header().Set("Content-Type", "text/plain; charset=utf-8")
	_, _ = io.WriteString(w, "ok\n")
}
