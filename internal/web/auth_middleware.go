package web

import (
	"context"
	"errors"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"

	"github.com/nyashahama/ductdelta-app/internal/app"
	"github.com/nyashahama/ductdelta-app/internal/auth"
	"github.com/nyashahama/ductdelta-app/internal/domain"
)

type authenticatedKey struct{}
type pageTokenKey struct{}

// Read-only layouts also need to recognize a change of browser session.
// Form handlers already supply their session-bound token.
func pageToken(ctx context.Context, formToken string) string {
	if formToken != "" {
		return formToken
	}
	token, _ := ctx.Value(pageTokenKey{}).(string)
	return token
}

type streamSessionKey struct{}

func streamSessionActive(ctx context.Context) bool {
	check, ok := ctx.Value(streamSessionKey{}).(func(context.Context) error)
	return !ok || check(ctx) == nil
}

// AuthenticatedSession returns the live session attached by Authenticate.
func AuthenticatedSession(ctx context.Context) (auth.Session, bool) {
	session, ok := ctx.Value(authenticatedKey{}).(auth.Session)
	return session, ok
}

// Authenticate applies authentication, cookie CSRF, and per-instance user limits.
func Authenticate(service *app.Identity, credentials *auth.Credentials, next http.Handler) http.Handler {
	limits := identityLimits{users: make(map[domain.UserID]identityBucket)}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		path := r.URL.Path
		if !needsIdentity(path) {
			next.ServeHTTP(w, r)
			return
		}
		w.Header().Set("Cache-Control", "no-store")
		token, kind := sessionCredential(r)
		session, err := service.Authenticate(r.Context(), token, kind)
		if err != nil {
			if errors.Is(err, domain.ErrUnauthenticated) && htmlRoute(path) {
				if redirectToSignIn(w, r) {
					return
				}
			}
			WriteProblem(w, r, err)
			return
		}
		observeIdentity(r.Context(), session.Principal.TenantID.String(), session.Principal.UserID.String())
		if kind == auth.Cookie && mutates(r.Method) {
			if err := verifyCookieCSRF(r, credentials, session.Principal.SessionID); err != nil {
				WriteProblem(w, r, err)
				return
			}
		}
		stream := isIdentityStream(r)
		if !limits.allow(session.Principal.UserID, time.Now(), stream) {
			if !stream && htmlRoute(path) && r.Header.Get("HX-Request") != "true" && strings.Contains(r.Header.Get("Accept"), "text/html") {
				w.Header().Set("Retry-After", "1")
				renderIdentityHTML(w, r, http.StatusTooManyRequests, identityPage("Wait a moment", "", retryNavigation(mutates(r.Method))))
				return
			}
			WriteProblem(w, r, &domain.RateLimitError{RetryAfter: time.Second})
			return
		}
		if stream {
			defer limits.closeStream(session.Principal.UserID)
		}
		ctx := context.WithValue(r.Context(), authenticatedKey{}, session)
		if kind == auth.Cookie && htmlRoute(path) {
			ctx = context.WithValue(ctx, pageTokenKey{}, credentials.CSRF(session.Principal.SessionID.String()))
		}
		if stream {
			ctx = context.WithValue(ctx, streamSessionKey{}, func(ctx context.Context) error {
				return service.CheckStreamSession(ctx, session.Principal)
			})
		}
		inner := r.WithContext(ctx)
		next.ServeHTTP(w, inner)
		r.Pattern = inner.Pattern
	})
}

func needsIdentity(path string) bool {
	switch path {
	case "/v1/auth/email/start", "/v1/auth/email/verify", "/app/sign-in", "/app/sign-in/start", "/app/sign-in/verify":
		return false
	}
	return htmlRoute(path) || strings.HasPrefix(path, "/v1/")
}

func sessionCredential(r *http.Request) (string, auth.SessionKind) {
	if header := r.Header.Get("Authorization"); header != "" && strings.HasPrefix(r.URL.Path, "/v1/") {
		scheme, value, ok := strings.Cut(header, " ")
		if ok && strings.EqualFold(scheme, "Bearer") {
			return value, auth.Bearer
		}
		return "", auth.Bearer
	}
	cookie, err := r.Cookie(sessionCookie)
	if err != nil {
		return "", auth.Cookie
	}
	return cookie.Value, auth.Cookie
}

func redirectToSignIn(w http.ResponseWriter, r *http.Request) bool {
	if r.Header.Get("HX-Request") == "true" {
		w.Header().Set("HX-Redirect", "/app/sign-in")
		w.WriteHeader(http.StatusUnauthorized)
		return true
	}
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		return false
	}
	target := "/app/sign-in"
	if next := safeNext(r.URL.RequestURI()); next != "" {
		target += "?" + url.Values{"next": {next}}.Encode()
	}
	http.Redirect(w, r, target, http.StatusSeeOther)
	return true
}

func safeNext(next string) string {
	path, err := url.ParseRequestURI(next)
	if err != nil || !htmlRoute(path.Path) || path.IsAbs() || path.Host != "" ||
		strings.Contains(path.Path, "\\") {
		return ""
	}
	return path.RequestURI()
}

func mutates(method string) bool {
	return method == http.MethodPost || method == http.MethodPatch || method == http.MethodDelete
}

func verifyCookieCSRF(r *http.Request, credentials *auth.Credentials, session domain.AuthSessionID) error {
	token := r.Header.Get("X-CSRF-Token")
	if token == "" && htmlRoute(r.URL.Path) {
		if r.URL.Path == "/admin/visits" && strings.HasPrefix(r.Header.Get("Content-Type"), "multipart/form-data") {
			// The HTTP middleware caps the entire body at 1 MiB.
			if err := r.ParseMultipartForm(1 << 20); err != nil {
				return identityBodyError(err)
			}
		} else if err := r.ParseForm(); err != nil {
			return err
		}
		token = r.PostForm.Get("_csrf")
	}
	if !credentials.CheckCSRF(session.String(), token) {
		return domain.ErrForbidden
	}
	return nil
}

func isIdentityStream(r *http.Request) bool {
	path := r.URL.Path
	return r.Method == http.MethodGet && strings.HasSuffix(path, "/stream") &&
		(strings.HasPrefix(path, "/v1/sessions/") || strings.HasPrefix(path, "/app/sessions/"))
}

type identityBucket struct {
	at      time.Time
	tokens  float64
	streams int
}

type identityLimits struct {
	mu        sync.Mutex
	users     map[domain.UserID]identityBucket
	lastSweep time.Time
}

const (
	identityTokensPerSecond = 2
	identityBurst           = 30
	maxIdentityStreams      = 5
)

func (l *identityLimits) allow(id domain.UserID, now time.Time, stream bool) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	if now.Sub(l.lastSweep) >= 5*time.Minute {
		for user, bucket := range l.users {
			if bucket.streams == 0 && now.Sub(bucket.at) >= 5*time.Minute {
				delete(l.users, user)
			}
		}
		l.lastSweep = now
	}
	bucket, found := l.users[id]
	if !found {
		bucket.tokens = identityBurst
	} else {
		bucket.tokens = min(identityBurst, bucket.tokens+now.Sub(bucket.at).Seconds()*identityTokensPerSecond)
	}
	bucket.at = now
	allowed := bucket.tokens >= 1 && (!stream || bucket.streams < maxIdentityStreams)
	if allowed {
		bucket.tokens--
		if stream {
			bucket.streams++
		}
	}
	l.users[id] = bucket
	return allowed
}

func (l *identityLimits) closeStream(id domain.UserID) {
	l.mu.Lock()
	bucket := l.users[id]
	bucket.streams--
	l.users[id] = bucket
	l.mu.Unlock()
}
