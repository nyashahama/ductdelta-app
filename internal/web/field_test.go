package web

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/nyashahama/ductdelta-app/internal/app"
	"github.com/nyashahama/ductdelta-app/internal/auth"
	"github.com/nyashahama/ductdelta-app/internal/domain"
)

type jobWebFixture struct {
	app.FieldRepository
	job domain.JobRecord
}

func (f jobWebFixture) ListJobs(context.Context, auth.Principal, domain.JobFilter) ([]domain.JobRecord, error) {
	return []domain.JobRecord{f.job}, nil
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
