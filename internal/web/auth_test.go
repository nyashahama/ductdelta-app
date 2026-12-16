package web

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"slices"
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

func TestMobileProfileReportsTheResolvedSessionExpiry(t *testing.T) {
	credentials, err := auth.NewCredentials([]byte(strings.Repeat("x", 32)))
	if err != nil {
		t.Fatal(err)
	}
	token, err := credentials.NewToken()
	if err != nil {
		t.Fatal(err)
	}
	expires := time.Now().UTC().Add(9 * time.Hour)
	user, _ := domain.ParseUserID("01999724-7596-7707-8a20-fd53f31d5cae")
	tenant, _ := domain.ParseTenantID("01999724-7596-7707-8a20-fd53f31d5caf")
	repo := identityHTTPRepository{session: auth.Session{
		Principal: auth.Principal{UserID: user, TenantID: tenant, Kind: auth.Bearer, Role: auth.Tech},
		Profile:   auth.Profile{User: auth.User{ID: user, Role: auth.Tech, Active: true}, Tenant: auth.Tenant{ID: tenant}},
		ExpiresAt: expires,
	}}
	service := app.NewIdentity(repo, credentials)
	mux := http.NewServeMux()
	RegisterAuth(mux, service, credentials, true)
	req := httptest.NewRequest(http.MethodGet, "/v1/me", nil)
	req.Header.Set("Authorization", "Bearer "+token)
	reply := httptest.NewRecorder()
	Authenticate(service, credentials, mux).ServeHTTP(reply, req)
	var profile struct {
		auth.Profile
		ExpiresAt time.Time `json:"expires_at"`
	}
	if err := json.Unmarshal(reply.Body.Bytes(), &profile); err != nil {
		t.Fatal(err)
	}
	if reply.Code != http.StatusOK || !profile.ExpiresAt.Equal(expires) ||
		profile.User.ID != user || profile.Tenant.ID != tenant || profile.User.Role != auth.Tech || strings.Contains(reply.Body.String(), token) {
		t.Fatalf("unexpected mobile profile: status %d, role %q, expiry %v", reply.Code, profile.User.Role, profile.ExpiresAt)
	}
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
	cookies := slices.DeleteFunc(reply.Result().Cookies(), func(c *http.Cookie) bool { return c.Name == deviceCookie })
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

type deviceRecordingRepository struct {
	identityHTTPRepository
	known *[]bool
}

func (r deviceRecordingRepository) IssueCode(_ context.Context, input auth.IssueCode) error {
	*r.known = append(*r.known, input.KnownDevice)
	return nil
}

func (r deviceRecordingRepository) ExchangeCode(_ context.Context, input auth.ExchangeCode) (auth.Session, error) {
	*r.known = append(*r.known, input.KnownDevice)
	return r.session, nil
}

func TestSignInIssuesAndHonoursDeviceProofs(t *testing.T) {
	credentials, err := auth.NewCredentials([]byte(strings.Repeat("x", 32)))
	if err != nil {
		t.Fatal(err)
	}
	var known []bool
	service := app.NewIdentity(deviceRecordingRepository{known: &known}, credentials)
	mux := http.NewServeMux()
	RegisterAuth(mux, service, credentials, true)
	handler := Authenticate(service, credentials, mux)
	send := func(path, contentType, body string, cookie *http.Cookie) *httptest.ResponseRecorder {
		t.Helper()
		req := httptest.NewRequest("POST", path, strings.NewReader(body))
		req.Header.Set("Content-Type", contentType)
		if cookie != nil {
			req.AddCookie(cookie)
		}
		out := httptest.NewRecorder()
		handler.ServeHTTP(out, req)
		return out
	}
	deviceCookie := func(out *httptest.ResponseRecorder) *http.Cookie {
		t.Helper()
		for _, c := range out.Result().Cookies() {
			if c.Name == "dd_device" {
				if !c.HttpOnly || !c.Secure || c.Path != "/" || c.MaxAge <= 0 {
					t.Fatalf("device cookie attributes = %+v", c)
				}
				return c
			}
		}
		t.Fatalf("no device cookie in %v", out.Header())
		return nil
	}

	mobile := send("/v1/auth/email/verify", "application/json", `{"email":"alice@example.test","code":"123456","client":"mobile"}`, nil)
	var body struct {
		DeviceProof string `json:"device_proof"`
	}
	if err := json.Unmarshal(mobile.Body.Bytes(), &body); err != nil || !credentials.CheckDeviceProof("alice@example.test", body.DeviceProof, time.Now()) {
		t.Fatalf("mobile sign-in device proof = %q, %v (%s)", body.DeviceProof, err, mobile.Body.String())
	}
	webAPI := deviceCookie(send("/v1/auth/email/verify", "application/json", `{"email":"alice@example.test","code":"123456","client":"web"}`, nil))
	if strings.Contains(webAPI.Value, "device_proof") || !credentials.CheckDeviceProof("alice@example.test", webAPI.Value, time.Now()) {
		t.Fatalf("web device cookie = %q", webAPI.Value)
	}
	page := deviceCookie(send("/app/sign-in/verify", "application/x-www-form-urlencoded", "email=alice%40example.test&code=123456", nil))

	known = nil
	other := credentials.DeviceProof("mallory@example.test", time.Now())
	send("/v1/auth/email/start", "application/json", `{"email":"alice@example.test","device_proof":"`+body.DeviceProof+`"}`, nil)
	send("/v1/auth/email/start", "application/json", `{"email":"alice@example.test","device_proof":"`+other+`"}`, nil)
	send("/v1/auth/email/start", "application/json", `{"email":"alice@example.test"}`, webAPI)
	send("/app/sign-in/start", "application/x-www-form-urlencoded", "email=alice%40example.test", page)
	send("/app/sign-in/start", "application/x-www-form-urlencoded", "email=alice%40example.test", nil)
	send("/v1/auth/email/verify", "application/json", `{"email":"alice@example.test","code":"123456","client":"mobile","device_proof":"`+body.DeviceProof+`"}`, nil)
	if want := []bool{true, false, true, true, false, true}; !slices.Equal(known, want) {
		t.Fatalf("known device per request = %v, want %v", known, want)
	}
}

func TestSignInOpensRoleWorkspaceUnlessReturningToARequestedPage(t *testing.T) {
	credentials, err := auth.NewCredentials([]byte(strings.Repeat("x", 32)))
	if err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		role       auth.Role
		next, want string
	}{
		{auth.Tech, "", "/app/jobs"},
		{auth.Lead, "", "/admin"},
		{auth.Admin, "", "/admin"},
		{auth.Lead, "%2Fadmin%2Fhelp", "/admin/help"},
		{auth.Admin, "%2F%2Fexample.org", "/admin"},
	} {
		repo := identityHTTPRepository{session: auth.Session{
			Principal: auth.Principal{Role: tc.role},
			Profile:   auth.Profile{User: auth.User{Role: tc.role, Active: true}},
		}}
		mux := http.NewServeMux()
		RegisterAuth(mux, app.NewIdentity(repo, credentials), credentials, true)
		req := httptest.NewRequest(http.MethodPost, "/app/sign-in/verify",
			strings.NewReader("email=alice%40example.test&code=123456&next="+tc.next))
		req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
		out := httptest.NewRecorder()
		mux.ServeHTTP(out, req)
		if out.Code != http.StatusSeeOther || out.Header().Get("Location") != tc.want {
			t.Errorf("%s with next %q got %d redirect to %q, want %s", tc.role, tc.next, out.Code, out.Header().Get("Location"), tc.want)
		}
	}
}
