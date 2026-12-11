package web

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/nyashahama/ductdelta-app/internal/auth"
	"github.com/nyashahama/ductdelta-app/internal/domain"
)

func TestManualUploadPageRequiresLead(t *testing.T) {
	const id = "01999724-7596-7707-8a20-fd53f31d5ca1"
	user, _ := domain.ParseUserID(id)
	tenant, _ := domain.ParseTenantID(id)
	session, _ := domain.ParseAuthSessionID(id)
	credentials, err := auth.NewCredentials([]byte(strings.Repeat("x", 32)))
	if err != nil {
		t.Fatal(err)
	}
	for _, role := range []auth.Role{auth.Tech, auth.Lead} {
		mux := http.NewServeMux()
		RegisterLibrary(mux, nil, func(*http.Request) (auth.Principal, error) {
			return auth.Principal{UserID: user, TenantID: tenant, SessionID: session, Role: role}, nil
		}, credentials)
		out := httptest.NewRecorder()
		mux.ServeHTTP(out, httptest.NewRequest(http.MethodGet, "/admin/documents/new", nil))
		if role == auth.Tech && out.Code != http.StatusForbidden {
			t.Fatalf("tech upload page returned %d", out.Code)
		}
		if role == auth.Lead && (out.Code != http.StatusOK || !strings.Contains(out.Body.String(), "application/pdf") || !strings.Contains(out.Body.String(), credentials.CSRF(id))) {
			t.Fatalf("lead upload page returned %d: %s", out.Code, out.Body.String())
		}
	}
}
