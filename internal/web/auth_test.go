package web

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/nyashahama/ductdelta-app/internal/app"
	"github.com/nyashahama/ductdelta-app/internal/auth"
	"github.com/nyashahama/ductdelta-app/internal/domain"
)

type identityHTTPRepository struct {
	app.IdentityRepository
	session auth.Session
}

func (r identityHTTPRepository) ExchangeCode(context.Context, auth.ExchangeCode) (auth.Session, error) {
	return r.session, nil
}

func (r identityHTTPRepository) ResolveSession(context.Context, [32]byte, auth.SessionKind) (auth.Session, error) {
	return r.session, nil
}

func (r identityHTTPRepository) RevokeDevice(context.Context, auth.Principal, domain.AuthSessionID, string) error {
	return nil
}

func TestWebCookieRequiresCSRF(t *testing.T) {
	const id = "01999724-7596-7707-8a20-fd53f31d5cae"
	user, _ := domain.ParseUserID(id)
	tenant, _ := domain.ParseTenantID(id)
	session, _ := domain.ParseAuthSessionID(id)
	repo := identityHTTPRepository{session: auth.Session{
		Principal: auth.Principal{UserID: user, TenantID: tenant, SessionID: session, Role: auth.Tech, Kind: auth.Cookie},
		ExpiresAt: time.Now().Add(time.Hour),
	}}
	credentials, err := auth.NewCredentials([]byte(strings.Repeat("x", 32)))
	if err != nil {
		t.Fatal(err)
	}
	service := app.NewIdentity(repo, credentials)
	mux := http.NewServeMux()
	RegisterAuth(mux, service, credentials, true)
	handler := Authenticate(service, credentials, mux)
	req := httptest.NewRequest(http.MethodPost, "/v1/auth/email/verify",
		strings.NewReader(`{"email":"test@example.test","code":"123456","client":"web"}`))
	req.Header.Set("Content-Type", "application/json")
	reply := httptest.NewRecorder()
	handler.ServeHTTP(reply, req)
	cookies := reply.Result().Cookies()
	if reply.Code != http.StatusOK || len(cookies) != 1 || !cookies[0].HttpOnly || !cookies[0].Secure || cookies[0].SameSite != http.SameSiteLaxMode {
		t.Fatalf("verify returned %d and %v", reply.Code, cookies)
	}
	if strings.Contains(reply.Body.String(), cookies[0].Value) {
		t.Fatal("web response exposed the session token in its body")
	}
	for _, tc := range []struct {
		csrf   string
		status int
	}{
		{"", http.StatusForbidden}, {credentials.CSRF(id), http.StatusNoContent},
	} {
		req := httptest.NewRequest(http.MethodPost, "/v1/auth/sign-out", nil)
		req.AddCookie(cookies[0])
		req.Header.Set("X-CSRF-Token", tc.csrf)
		out := httptest.NewRecorder()
		handler.ServeHTTP(out, req)
		if out.Code != tc.status {
			t.Fatalf("sign-out returned %d, want %d", out.Code, tc.status)
		}
	}
}

func TestSignInRedirectSafety(t *testing.T) {
	for _, route := range []string{"//evil.test/", "https://evil.test", "/%2fevil.test", "/app/%5cevil.test"} {
		if got := safeNext(route); got != "" {
			t.Errorf("safeNext(%q) = %q", route, got)
		}
	}
	if got := safeNext("/app/jobs?filter=open"); got != "/app/jobs?filter=open" {
		t.Fatalf("allowed next path changed: %q", got)
	}
}
