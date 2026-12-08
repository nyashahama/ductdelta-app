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

func (r identityHTTPRepository) IssueCode(context.Context, auth.IssueCode) error {
	return nil
}

func TestBrowserSignInFormAndRedirect(t *testing.T) {
	credentials, err := auth.NewCredentials([]byte(strings.Repeat("x", 32)))
	if err != nil {
		t.Fatal(err)
	}
	service := app.NewIdentity(identityHTTPRepository{}, credentials)
	mux := http.NewServeMux()
	RegisterAuth(mux, service, credentials, true)
	handler := Authenticate(service, credentials, mux)

	for _, test := range []struct {
		method, path, form, expectedBody, location, origin string
		status                                             int
	}{
		{method: "GET", path: "/app/sign-in?email=alice%40example.test", expectedBody: `value="alice@example.test"`, status: 200},
		{method: "POST", path: "/app/sign-in/start", form: "email=alice%40example.test", expectedBody: "If that address has an account", status: 200},
		{method: "POST", path: "/app/sign-in/start", form: "email=bad", expectedBody: "Enter a valid email address", status: 422},
		{method: "POST", path: "/app/sign-in/verify", form: "email=alice%40example.test&code=123456&next=%2Fapp%2Fme", location: "/app/me", status: 303},
		{method: "POST", path: "/app/sign-in/verify", form: "email=alice%40example.test&code=123456&next=%2F%2Fevil.test", location: "/app/jobs", status: 303},
		{method: "POST", path: "/app/sign-in/start", origin: "https://external.test", form: "email=alice%40example.test", status: 403},
		{method: "GET", path: "/app/me", location: "/app/sign-in?next=%2Fapp%2Fme", status: 303},
	} {
		t.Run(test.method+" "+test.path+" "+test.form, func(t *testing.T) {
			req := httptest.NewRequest(test.method, test.path, strings.NewReader(test.form))
			req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
			if test.origin != "" {
				req.Header.Set("Origin", test.origin)
			}
			out := httptest.NewRecorder()
			handler.ServeHTTP(out, req)
			if out.Code != test.status {
				t.Fatalf("status = %d, want %d (%s)", out.Code, test.status, out.Body.String())
			}
			if got := out.Header().Get("Location"); got != test.location {
				t.Fatalf("Location = %q, want %q", got, test.location)
			}
			if !strings.Contains(out.Body.String(), test.expectedBody) {
				t.Fatalf("response missing %q", test.expectedBody)
			}
		})
	}
}
