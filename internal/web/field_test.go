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

type jobWebFixture struct {
	app.FieldRepository
	job     domain.JobRecord
	contact domain.ManualContact
}

func (f jobWebFixture) ListJobs(context.Context, auth.Principal, domain.JobFilter) ([]domain.JobRecord, error) {
	return []domain.JobRecord{f.job}, nil
}

func (f jobWebFixture) ListAssets(_ context.Context, actor auth.Principal, filter domain.AssetFilter) ([]domain.AssetRecord, error) {
	if actor.Role != auth.Admin || filter.Query != "fixture" {
		return nil, domain.ErrForbidden
	}
	return []domain.AssetRecord{{AssetInput: domain.AssetInput{ID: domain.AssetID{1}, ManufacturerText: "Synthetic", ModelText: "Unit"}, SiteName: "Bench"}}, nil
}

func TestAssetSerialLookupRejectsIncompletePairs(t *testing.T) {
	credentials, err := auth.NewCredentials([]byte(strings.Repeat("x", 32)))
	if err != nil {
		t.Fatal(err)
	}
	mux := http.NewServeMux()
	RegisterField(mux, app.NewField(jobWebFixture{}), credentials)
	for _, query := range []string{
		"serial=123", "manufacturer=Trane", "manufacturer=&serial=", "manufacturer=+++&serial=123",
		"manufacturer=Trane&serial=" + strings.Repeat("A", 101), "manufacturer=Trane&serial=X%00",
	} {
		req := httptest.NewRequest(http.MethodGet, "/v1/assets?"+query, nil)
		actor := auth.Principal{TenantID: domain.TenantID{1}, UserID: domain.UserID{2}, Role: auth.Tech}
		req = req.WithContext(context.WithValue(req.Context(), authenticatedKey{}, auth.Session{Principal: actor}))
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, req)
		if w.Code != http.StatusBadRequest {
			t.Errorf("invalid asset lookup %q returned %d", query, w.Code)
		}
	}
}

func TestBackOfficeAssetDiscoveryAndAuthorization(t *testing.T) {
	creds, _ := auth.NewCredentials([]byte(strings.Repeat("x", 32)))
	mux := http.NewServeMux()
	RegisterField(mux, app.NewField(jobWebFixture{}), creds)
	for _, tc := range []struct {
		role         auth.Role
		method, path string
		status       int
	}{
		{auth.Admin, "GET", "/admin/assets?q=fixture", 200},
		{auth.Tech, "GET", "/admin/assets", 403},
		{auth.Tech, "POST", "/admin/assets/00000000-0000-7000-8000-000000000001", 403},
	} {
		req := httptest.NewRequest(tc.method, tc.path, nil)
		req = req.WithContext(context.WithValue(req.Context(), authenticatedKey{}, auth.Session{Principal: auth.Principal{TenantID: domain.TenantID{1}, UserID: domain.UserID{2}, Role: tc.role}}))
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, req)
		if w.Code != tc.status || w.Code == 200 && !strings.Contains(w.Body.String(), "Synthetic Unit at Bench") {
			t.Fatalf("%s %s as %s: %d", tc.method, tc.path, tc.role, w.Code)
		}
	}
}

func TestFieldJobListRendersScopedResults(t *testing.T) {
	tenant, _ := domain.ParseTenantID("01999724-7596-7707-8a20-fd53f31d5ca1")
	user, _ := domain.ParseUserID("01999724-7596-7707-8a20-fd53f31d5ca2")
	job, _ := domain.ParseJobID("01999724-7596-7707-8a20-fd53f31d5ca3")
	credentials, err := auth.NewCredentials([]byte(strings.Repeat("x", 32)))
	if err != nil {
		t.Fatal(err)
	}
	fault := "Fan fails to start"
	mux := http.NewServeMux()
	RegisterField(mux, app.NewField(jobWebFixture{job: domain.JobRecord{
		ID: job, Status: domain.JobOpen, ReportedFault: &fault, Version: 1,
	}}), credentials)
	for _, tc := range []struct{ path, pattern string }{
		{"/v1/jobs", `"reported_fault":"Fan fails to start"`},
		{"/v1/jobs?view=day", `"reported_fault":"Fan fails to start"`},
		{"/app/jobs", "Fan fails to start"},
		{"/app/jobs?status=closed", "Fan fails to start"},
	} {
		r := httptest.NewRequest(http.MethodGet, tc.path, nil)
		r = r.WithContext(context.WithValue(r.Context(), authenticatedKey{}, auth.Session{
			Principal: auth.Principal{TenantID: tenant, UserID: user, Role: auth.Tech},
		}))
		reply := httptest.NewRecorder()
		mux.ServeHTTP(reply, r)
		if reply.Code != 200 || !strings.Contains(reply.Body.String(), tc.pattern) {
			t.Fatalf("%s returned %d, missing %q", tc.path, reply.Code, tc.pattern)
		}
	}
}

func TestJobListRejectsInvalidFilters(t *testing.T) {
	credentials, _ := auth.NewCredentials([]byte(strings.Repeat("x", 32)))
	mux := http.NewServeMux()
	RegisterField(mux, app.NewField(jobWebFixture{}), credentials)
	id, _ := domain.ParseJobID("01999724-7596-7707-8a20-fd53f31d5ca3")
	last := domain.JobRecord{ID: id, OpenedAt: time.Unix(1, 0)}
	for _, query := range []string{
		"include=not-a-field", "view=other", "view=history&status=open",
		"view=day&cursor=" + *makeFieldCursor(last.Cursor(domain.JobQueue)),
		"view=history&cursor=" + *makeFieldCursor(last.Cursor(domain.JobDay)),
		"cursor=" + *makeFieldCursor(last.Cursor(domain.JobHistory)),
	} {
		r := httptest.NewRequest(http.MethodGet, "/v1/jobs?"+query, nil)
		r = r.WithContext(context.WithValue(r.Context(), authenticatedKey{}, auth.Session{
			Principal: auth.Principal{TenantID: domain.TenantID{1}, UserID: domain.UserID{2}, Role: auth.Tech},
		}))
		reply := httptest.NewRecorder()
		mux.ServeHTTP(reply, r)
		if reply.Code != http.StatusBadRequest {
			t.Errorf("job filter %q returned %d", query, reply.Code)
		}
	}
}

func TestReopenRequiresExplicitSameFaultConfirmation(t *testing.T) {
	var body strings.Builder
	fixID := domain.FixRecordID{1}
	job := domain.JobDetail{JobRecord: domain.JobRecord{Status: domain.JobClosed}, JobLinks: domain.JobLinks{FixRecordID: &fixID}}
	if err := fieldJobDetails(job, "", true, false).Render(t.Context(), &body); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(body.String(), `value="same_fault"`) || strings.Contains(body.String(), ` checked`) {
		t.Fatalf("missing unchecked return confirmation: %s", body.String())
	}
}

func TestWorkspaceShowsOnlyLinksTheViewerCanOpen(t *testing.T) {
	credentials, err := auth.NewCredentials([]byte(strings.Repeat("x", 32)))
	if err != nil {
		t.Fatal(err)
	}
	mux := http.NewServeMux()
	RegisterField(mux, app.NewField(jobWebFixture{}), credentials)
	tenant, _ := domain.ParseTenantID("01999724-7596-7707-8a20-fd53f31d5caf")
	user, _ := domain.ParseUserID("01999724-7596-7707-8a20-fd53f31d5cae")
	for _, role := range []auth.Role{auth.Tech, auth.Lead, auth.Admin} {
		r := httptest.NewRequest(http.MethodGet, "/app/jobs", nil)
		r = r.WithContext(context.WithValue(r.Context(), authenticatedKey{}, auth.Session{
			Principal: auth.Principal{TenantID: tenant, UserID: user, Role: role},
		}))
		out := httptest.NewRecorder()
		mux.ServeHTTP(out, r)
		if out.Code != http.StatusOK {
			t.Fatalf("workspace status %d for %s", out.Code, role)
		}
		for path, want := range map[string]bool{
			"/app/library": true, "/app/me": true, "/admin": role != auth.Tech,
			"/admin/setup": role != auth.Tech, "/admin/help": role != auth.Tech,
			"/admin/follow-ups": role != auth.Tech, "/admin/fixes": role != auth.Tech,
			"/admin/users": role == auth.Admin, "/admin/imports": role == auth.Admin,
			"/admin/exports": role == auth.Admin,
		} {
			if strings.Contains(out.Body.String(), `href="`+path+`"`) != want {
				t.Errorf("%s workspace link to %s: want %t", role, path, want)
			}
		}
	}
}

func (f jobWebFixture) ManualContact(context.Context, auth.Principal) (domain.ManualContact, error) {
	return f.contact, nil
}

func TestManualContactResponse(t *testing.T) {
	for _, tc := range []struct {
		role     auth.Role
		selected bool
		status   int
		body     string
	}{
		{"", true, 401, ""},
		{auth.Tech, false, 200, "{}"},
		{auth.Tech, true, 200, `{"name":"River Lee","role":"lead"}`},
	} {
		mux := http.NewServeMux()
		f := jobWebFixture{}
		if tc.selected {
			f.contact = domain.ManualContact{ID: domain.UserID{7}, Name: "River Lee", Role: "lead", Version: 8}
		}
		RegisterField(mux, app.NewField(f), nil)
		r := httptest.NewRequest(http.MethodGet, "/v1/library/contact", nil)
		if tc.role != "" {
			actor := auth.Principal{TenantID: domain.TenantID{1}, UserID: domain.UserID{2}, Role: tc.role}
			r = r.WithContext(context.WithValue(r.Context(), authenticatedKey{}, auth.Session{Principal: actor}))
		}
		out := httptest.NewRecorder()
		mux.ServeHTTP(out, r)
		if out.Code != tc.status || (tc.body != "" && (strings.TrimSpace(out.Body.String()) != tc.body || out.Header().Get("Cache-Control") != "no-store")) {
			t.Errorf("unexpected contact %d %s", out.Code, out.Body.String())
		}
	}
}
