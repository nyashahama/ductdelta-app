// Package web is the HTTP layer: routing, request decoding, error mapping, SSE
// streams, the /v1 API and the server-rendered pages. Handlers parse and
// authorize, then call internal/app services; they hold no business rules.
package web

import (
	"io"
	"net/http"
)

// NewHandler returns the server's root HTTP handler.
func NewHandler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", healthz)
	return mux
}

// healthz reports that the process is alive. Readiness (database reachable,
// migrations current) is a separate /readyz check, added with the store.
func healthz(w http.ResponseWriter, _ *http.Request) {
	w.Header().Set("Content-Type", "text/plain; charset=utf-8")
	_, _ = io.WriteString(w, "ok\n")
}
