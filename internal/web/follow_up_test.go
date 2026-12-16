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

type followWeb struct {
	app.FieldRepository
	state domain.FollowUpState
	saved domain.FollowUpInput
}

func (f *followWeb) FollowUp(context.Context, auth.Principal, domain.JobID) (domain.FollowUpState, error) {
	return f.state, nil
}

func (f *followWeb) PendingFollowUps(context.Context, auth.Principal, int) ([]domain.FollowUp, error) {
	return []domain.FollowUp{*f.state.Pending}, nil
}

func (f *followWeb) SaveFollowUp(_ context.Context, _ auth.Principal, a domain.JobAction, i domain.FollowUpInput, _ string) (domain.JobRecord, error) {
	if a.ID != f.state.Job.ID || a.Version != 1 || a.Key.IsZero() {
		return domain.JobRecord{}, domain.ErrBadRequest
	}
	f.saved = i
	return f.state.Job, nil
}

func TestFollowUpPages(t *testing.T) {
	tenant, _ := domain.ParseTenantID(newFieldKey())
	user, _ := domain.ParseUserID(newFieldKey())
	job, _ := domain.ParseJobID(newFieldKey())
	creds, _ := auth.NewCredentials([]byte(strings.Repeat("x", 32)))
	mux := http.NewServeMux()
	f := &followWeb{state: domain.FollowUpState{
		Job: domain.JobRecord{ID: job, AssignedTo: &user, Version: 1},
		Pending: &domain.FollowUp{
			JobID: job, OwnerName: "Pat",
			FollowUpInput: domain.FollowUpInput{Result: "awaiting_part", Summary: "Fan stopped",
				NextAction: "Check stock", UpdateBy: "2030-01-01", OwnerID: user},
		},
		Owners: []domain.FollowUpOwner{{ID: user, Name: "Lee"}},
	}}
	RegisterField(mux, app.NewField(f), creds)
	list := "/admin/follow-ups"
	page := list + "/" + job.String()
	field := "/app/jobs/" + job.String() + "/follow-up"
	api := "/v1/jobs/" + job.String() + "/follow-up"
	for _, tc := range []struct {
		path, body, match string
		role              auth.Role
		status            int
	}{
		{list, "", "", auth.Tech, 403}, {page, "", "", auth.Tech, 403}, {list, "", "Inactive owner", auth.Lead, 200},
		{page, "", "Copy customer update", auth.Lead, 200}, {api, "", "Check stock", auth.Tech, 200},
		{field, "", "Copy customer update", auth.Tech, 200},
		{field, "version=1&idempotency_key=" + newFieldKey() + "&result=temporary&summary=Running&next_action=Call&update_by=2030-02-01&owner_id=" + user.String(), "", auth.Tech, 303},
		{api, `{"result":"temporary","summary":"Running","next_action":"Call","update_by":"2030-02-01","owner_id":"` + user.String() + `"}`, "", auth.Tech, 200},
		{page, "version=1&idempotency_key=" + newFieldKey() + "&result=temporary&summary=Running&next_action=Call&update_by=2030-02-01&owner_id=" + user.String(), "", auth.Lead, 303},
	} {
		f.state.Pending.OwnerActive = tc.path != list
		method := "GET"
		if tc.body != "" {
			method = "POST"
		}
		r := httptest.NewRequest(method, tc.path, strings.NewReader(tc.body))
		if tc.path == api {
			r.Header.Set("Content-Type", "application/json")
			r.Header.Set("If-Match", `"1"`)
			r.Header.Set("Idempotency-Key", newFieldKey())
		} else {
			r.Header.Set("Content-Type", "application/x-www-form-urlencoded")
		}
		r = r.WithContext(context.WithValue(r.Context(), authenticatedKey{}, auth.Session{Principal: auth.Principal{TenantID: tenant, UserID: user, Role: tc.role}}))
		reply := httptest.NewRecorder()
		f.saved = domain.FollowUpInput{}
		mux.ServeHTTP(reply, r)
		if tc.path == field && (strings.Contains(reply.Body.String(), "/admin/") || tc.status == 303 && reply.Header().Get("Location") != field) {
			t.Errorf("technician sent to wrong workspace, location %s", reply.Header().Get("Location"))
		}
		if reply.Code != tc.status || !strings.Contains(reply.Body.String(), tc.match) || tc.body != "" && f.saved.NextAction != "Call" {
			t.Errorf("%s %s returned %d, missing %q or action", method, tc.path, reply.Code, tc.match)
		}
	}
	f.state.Pending.Overdue = true
	for _, path := range []string{list, page, field, api} {
		role := auth.Lead
		if path == field || path == api {
			role = auth.Tech
		}
		r := httptest.NewRequest("GET", path, nil)
		r = r.WithContext(context.WithValue(r.Context(), authenticatedKey{}, auth.Session{Principal: auth.Principal{TenantID: tenant, UserID: user, Role: role}}))
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, r)
		body := w.Body.String()
		want := "Update overdue"
		if path == api {
			want = `"overdue":true`
		}
		if w.Code != 200 || !strings.Contains(body, want) || !strings.Contains(body, "Check stock") ||
			!strings.Contains(body, "2030-01-01") || strings.Contains(body, "Copy customer update") || strings.Contains(body, "We’ll update you by") {
			t.Errorf("%s did not retain and flag the expired plan without a copy action", path)
		}
	}
}

func TestFollowUpIdentity(t *testing.T) {
	id, _ := domain.ParseJobID(newFieldKey())
	item := domain.FollowUp{JobID: id, Site: "North plant", Serial: "SN-412"}
	var page strings.Builder
	if err := followUpList([]domain.FollowUp{item}, 0).Render(t.Context(), &page); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(page.String(), "North plant · S/N SN-412") || strings.Contains(page.String(), ">"+id.String()+" ") {
		t.Fatal("expected site and serial instead of internal job number")
	}
}

func (f *followWeb) GetJob(context.Context, auth.Principal, domain.JobID) (domain.JobRecord, error) {
	return f.state.Job, nil
}

func TestPlanFromUnverifiedReport(t *testing.T) {
	tenant, _ := domain.ParseTenantID(newFieldKey())
	user, _ := domain.ParseUserID(newFieldKey())
	job, _ := domain.ParseJobID(newFieldKey())
	asset, _ := domain.ParseAssetID(newFieldKey())
	creds, _ := auth.NewCredentials([]byte(strings.Repeat("x", 32)))
	mux := http.NewServeMux()
	f := &followWeb{state: domain.FollowUpState{Job: domain.JobRecord{ID: job, AssetID: &asset, AssignedTo: &user, Status: domain.JobOpen, Version: 1}}}
	RegisterField(mux, app.NewField(f), creds)
	for _, tc := range []struct {
		method   string
		status   int
		assigned bool
	}{
		{"GET", 200, true}, {"POST", 422, true}, {"GET", 200, false}, {"POST", 422, false},
	} {
		if !tc.assigned {
			f.state.Job.AssignedTo = nil
		}
		raw := "fix_id=" + newFieldKey() + "&service_result=unverified&verification=+&action=Checked"
		r := httptest.NewRequest(tc.method, "/app/jobs/"+job.String()+"/close", strings.NewReader(raw))
		r.Header.Set("Content-Type", "application/x-www-form-urlencoded")
		actor := auth.Principal{TenantID: tenant, UserID: user, Role: auth.Tech}
		r = r.WithContext(context.WithValue(r.Context(), authenticatedKey{}, auth.Session{Principal: actor}))
		out := httptest.NewRecorder()
		mux.ServeHTTP(out, r)
		link := strings.Contains(out.Body.String(), `href="/app/jobs/`+job.String()+`/follow-up"`)
		if out.Code != tc.status || link != tc.assigned || (tc.status == 422 && !strings.Contains(out.Body.String(), "Checked")) {
			t.Errorf("%s assigned=%v gave %d link=%v", tc.method, tc.assigned, out.Code, link)
		}
	}
}
