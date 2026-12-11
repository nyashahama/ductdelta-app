package web

import (
	"context"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/netip"
	"runtime/debug"
	"slices"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/nyashahama/ductdelta-app/internal/config"
	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/observe"
	"golang.org/x/mod/semver"
)

type requestKey struct{}
type requestInfo struct {
	tenantID, userID string
	id               string
	ip               netip.Addr
}

func observeIdentity(ctx context.Context, tenantID, userID string) {
	if v, ok := ctx.Value(requestKey{}).(*requestInfo); ok {
		v.tenantID = tenantID
		v.userID = userID
	}
}

func requestID(ctx context.Context) string {
	if v, ok := ctx.Value(requestKey{}).(*requestInfo); ok {
		return v.id
	}
	return ""
}

func resolvedIP(r *http.Request) netip.Addr {
	if v, ok := r.Context().Value(requestKey{}).(*requestInfo); ok {
		return v.ip
	}
	return clientIP(r, nil)
}

func clientIP(r *http.Request, trusted []netip.Prefix) netip.Addr {
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		host = r.RemoteAddr
	}
	peer, _ := netip.ParseAddr(host)
	peer = peer.Unmap()
	isTrusted := func(a netip.Addr) bool {
		return slices.ContainsFunc(trusted, func(p netip.Prefix) bool { return p.Contains(a) })
	}
	if !isTrusted(peer) {
		return peer
	}
	if fly, err := netip.ParseAddr(r.Header.Get("Fly-Client-IP")); err == nil {
		return fly.Unmap()
	}
	chain := strings.Split(strings.Join(r.Header.Values("X-Forwarded-For"), ","), ",")
	for _, s := range slices.Backward(chain) {
		addr, err := netip.ParseAddr(strings.TrimSpace(s))
		if err != nil {
			return peer
		}
		if !isTrusted(addr.Unmap()) {
			return addr.Unmap()
		}
	}
	return peer
}

const contentPolicy = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' https: data:; connect-src 'self' https:; frame-ancestors 'none'; base-uri 'self'; form-action 'self'"

func htmlRoute(path string) bool {
	return path == "/admin" || path == "/app" || strings.HasPrefix(path, "/admin/") || strings.HasPrefix(path, "/app/")
}

func securityHeaders(h http.Header, https, html bool) {
	h.Set("X-Content-Type-Options", "nosniff")
	h.Set("X-Frame-Options", "DENY")
	h.Set("Referrer-Policy", "strict-origin-when-cross-origin")
	if https {
		h.Set("Strict-Transport-Security", "max-age=63072000; includeSubDomains")
	}
	if html {
		h.Set("Content-Security-Policy", contentPolicy)
		h.Set("Cache-Control", "no-store")
	}
}

// observedWriter exposes the underlying writer to http.ResponseController for
// SSE flushing and write deadlines.
type observedWriter struct {
	http.ResponseWriter
	status, bytes int
}

func (w *observedWriter) Unwrap() http.ResponseWriter { return w.ResponseWriter }
func (w *observedWriter) WriteHeader(status int) {
	if status >= 100 && status < 200 {
		w.ResponseWriter.WriteHeader(status)
		return
	}
	if w.status == 0 {
		w.status = status
		w.ResponseWriter.WriteHeader(status)
	}
}
func (w *observedWriter) Write(p []byte) (int, error) {
	if w.status == 0 {
		w.WriteHeader(http.StatusOK)
	}
	n, err := w.ResponseWriter.Write(p)
	w.bytes += n
	return n, err
}
func (w *observedWriter) FlushError() error {
	if w.status == 0 {
		w.WriteHeader(http.StatusOK)
	}
	return http.NewResponseController(w.ResponseWriter).Flush()
}

func validRequestID(s string) bool {
	if len(s) < 1 || len(s) > 64 {
		return false
	}
	for i := range len(s) {
		if s[i] < 32 || s[i] > 126 {
			return false
		}
	}
	return true
}

// CancelStreamsOnShutdown gives diagnosis streams a shorter lifetime than
// ordinary requests. Reconnecting clients can replay durable session events.
func CancelStreamsOnShutdown(shutdown context.Context, next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !isIdentityStream(r) {
			next.ServeHTTP(w, r)
			return
		}
		ctx, cancel := context.WithCancel(r.Context())
		defer cancel()
		stop := context.AfterFunc(shutdown, cancel)
		defer stop()
		next.ServeHTTP(w, r.WithContext(ctx))
	})
}

func Middleware(c config.Config, log *slog.Logger, next http.Handler) http.Handler {
	https := strings.HasPrefix(c.BaseURL, "https://")
	return http.HandlerFunc(func(base http.ResponseWriter, r *http.Request) {
		id := r.Header.Get("X-Request-ID")
		if !validRequestID(id) {
			id = uuid.Must(uuid.NewV7()).String()
		}
		info := &requestInfo{id: id, ip: clientIP(r, c.TrustedProxyCIDRs)}
		r = r.WithContext(context.WithValue(r.Context(), requestKey{}, info))
		w := &observedWriter{ResponseWriter: base}
		w.Header().Set("X-Request-ID", id)
		isHTML := htmlRoute(r.URL.Path)
		securityHeaders(w.Header(), https, isHTML)
		start := time.Now()
		defer func() {
			if fault := recover(); fault != nil {
				log.Error("request panic", "request_id", id, "stack", string(debug.Stack()))
				// Response headers already sent: terminate the connection so a
				// partial JSON/HTML response cannot look like a success.
				if w.status != 0 {
					panic(http.ErrAbortHandler)
				}
				if isHTML {
					w.Header().Set("Content-Type", "text/html; charset=utf-8")
					w.WriteHeader(500)
					_, _ = io.WriteString(w, "<!doctype html><title>Request failed</title><h1>Request failed</h1>")
				} else {
					problem(w, r, 500, "internal", "")
				}
			}
			status := w.status
			if status == 0 {
				status = 200
			}
			observe.HTTP(r.Pattern, r.Method, status, time.Since(start))
			if r.URL.Path != "/healthz" || status != 200 {
				log.Info("request", "method", r.Method, "route", r.Pattern, "status", status, "duration_ms", time.Since(start).Milliseconds(), "bytes", w.bytes, "request_id", id, "tenant_id", info.tenantID, "user_id", info.userID)
			}
		}()
		limit := int64(1 << 20)
		if r.URL.Path == "/v1/sync" {
			limit = 2 << 20
		}
		r.Body = http.MaxBytesReader(w, r.Body, limit)
		if v := r.Header.Get("X-App-Version"); v != "" && strings.HasPrefix(r.URL.Path, "/v1/") {
			if !config.ValidVersion(v) {
				WriteProblem(w, r, domain.ErrBadRequest)
				return
			}
			if semver.Compare("v"+v, "v"+c.MinMobileAppVersion) < 0 {
				WriteProblem(w, r, domain.ErrUpgradeRequired)
				return
			}
		}
		next.ServeHTTP(w, r)
	})
}
