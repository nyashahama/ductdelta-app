package web

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"testing/synctest"
	"time"

	"github.com/nyashahama/ductdelta-app/internal/app"
	"github.com/nyashahama/ductdelta-app/internal/auth"
	"github.com/nyashahama/ductdelta-app/internal/domain"
)

func TestOfficeLimitRecovery(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		credentials, err := auth.NewCredentials([]byte(strings.Repeat("x", 32)))
		if err != nil {
			t.Fatal(err)
		}
		token, err := credentials.NewToken()
		if err != nil {
			t.Fatal(err)
		}
		p := auth.Principal{SessionID: domain.AuthSessionID{1}, UserID: domain.UserID{2}, TenantID: domain.TenantID{3}, Role: auth.Admin, Kind: auth.Cookie}
		service := app.NewIdentity(identityHTTPRepository{session: auth.Session{Principal: p}}, credentials)
		calls := 0
		h := Authenticate(service, credentials, http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { calls++; w.WriteHeader(200) }))
		request := func(method, path string) *httptest.ResponseRecorder {
			r := httptest.NewRequest(method, path, strings.NewReader("name=PrivateCustomer"))
			r.AddCookie(&http.Cookie{Name: sessionCookie, Value: token})
			r.Header.Set("Accept", "text/html,application/xhtml+xml")
			r.Header.Set("X-CSRF-Token", credentials.CSRF(p.SessionID.String()))
			out := httptest.NewRecorder()
			h.ServeHTTP(out, r)
			return out
		}
		for range identityBurst {
			if r := request("GET", "/admin"); r.Code != 200 {
				t.Fatal(r.Code)
			}
		}
		for _, tc := range []struct{ method, path, kind, help string }{
			{"GET", "/admin/visits", "text/html", "Reload this page"},
			{"POST", "/admin/visits", "text/html", "Your form was not submitted"},
			{"GET", "/v1/jobs", "application/problem+json", `"code":"rate_limited"`},
		} {
			r := request(tc.method, tc.path)
			if r.Code != 429 || r.Header().Get("Retry-After") != "1" || r.Header().Get("Cache-Control") != "no-store" ||
				!strings.HasPrefix(r.Header().Get("Content-Type"), tc.kind) || !strings.Contains(r.Body.String(), tc.help) ||
				strings.Contains(r.Body.String(), "PrivateCustomer") || strings.Contains(r.Body.String(), token) {
				t.Errorf("%s %s returned %d %s", tc.method, tc.path, r.Code, r.Body.String())
			}
		}
		if calls != identityBurst {
			t.Fatal("refused request reached the application")
		}
		time.Sleep(time.Second)
		if r := request("POST", "/admin/visits"); r.Code != 200 || calls != identityBurst+1 {
			t.Fatalf("retry %d calls=%d", r.Code, calls)
		}
	})
}
