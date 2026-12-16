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
	api := "/v1/jobs/" + job.String() + "/follow-up"
	for _, tc := range []struct {
		path, body, match string
		role              auth.Role
		status            int
	}{
		{list, "", "", auth.Tech, 403}, {page, "", "", auth.Tech, 403}, {list, "", "Inactive owner", auth.Lead, 200},
		{page, "", "Copy customer update", auth.Lead, 200}, {api, "", "Check stock", auth.Tech, 200},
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
		if reply.Code != tc.status || !strings.Contains(reply.Body.String(), tc.match) || tc.body != "" && f.saved.NextAction != "Call" {
			t.Errorf("%s %s returned %d, missing %q or action", method, tc.path, reply.Code, tc.match)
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
