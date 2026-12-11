package main

import (
	"context"
	"net/http"
	"testing"
	"time"
)

func TestHTTPServerReapsIdleConnectionsWithoutLimitingStreams(t *testing.T) {
	srv := newHTTPServer(":0", context.Background(), http.NotFoundHandler())
	if srv.ReadHeaderTimeout <= 0 || srv.ReadHeaderTimeout > 10*time.Second {
		t.Fatalf("read header timeout = %s", srv.ReadHeaderTimeout)
	}
	// Idle keep-alive connections must not hold a file descriptor forever.
	if srv.IdleTimeout <= 0 || srv.IdleTimeout > 2*time.Minute {
		t.Fatalf("idle timeout = %s", srv.IdleTimeout)
	}
	// Whole-request deadlines would cut SSE streams; handlers set per-write deadlines.
	if srv.ReadTimeout != 0 || srv.WriteTimeout != 0 {
		t.Fatalf("server deadlines would end streams: read %s, write %s", srv.ReadTimeout, srv.WriteTimeout)
	}
}
