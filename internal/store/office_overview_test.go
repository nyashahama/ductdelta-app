package store_test

import (
	"errors"
	"testing"

	"github.com/nyashahama/ductdelta-app/internal/auth"
	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/store"
)

func TestOfficeOverviewTracksAssignedQuestionsAndOpenWork(t *testing.T) {
	f := openFieldTest(t)
	ctx := t.Context()
	if _, err := f.app.OfficeOverview(ctx, f.tech); !errors.Is(err, domain.ErrForbidden) {
		t.Fatalf("tech read office totals: %v", err)
	}
	expect := func(actor auth.Principal, want domain.OfficeOverview) {
		t.Helper()
		if actor.TenantID == f.lead.TenantID {
			want.Contact = domain.ManualContact{ID: f.lead.UserID, Name: "Synthetic user", Role: "lead", Automatic: true}
		}
		if got, err := f.app.OfficeOverview(ctx, actor); err != nil || got != want {
			t.Fatalf("office totals: %+v, want %+v: %v", got, want, err)
		}
	}
	var want domain.OfficeOverview
	expect(f.lead, want)
	job := createFixJob(t, f)
	sid, _ := domain.ParseSessionID("01999724-7596-7707-8a20-fd53f31d5d06")
	if _, err := f.sessions.Start(ctx, f.tech, store.StartSession{ID: sid, JobID: job, Symptom: "Fan stops", Source: "typed"}); err != nil {
		t.Fatal(err)
	}
	qid, _ := domain.ParseLeadRequestID("01999724-7596-7707-8a20-fd53f31d5d07")
	if _, _, err := f.sessions.AskLead(ctx, f.tech, sid, domain.LeadQuestion{
		ID: qid, RecipientID: f.lead.UserID, Question: "Can you review this job?",
	}, "ask"); err != nil {
		t.Fatal(err)
	}
	runSQL(t, ctx, f.owner, `INSERT INTO job_follow_ups(tenant_id,job_id,job_version,result,summary,next_action,owner_id,update_by,recorded_by)
		SELECT tenant_id,id,version,'needs_lead','Fan issue','Call manager',$2,current_date-1,$2 FROM jobs WHERE id=$1`, job.String(), f.tech.UserID.String())
	want = domain.OfficeOverview{OpenJobs: 1, UnitGaps: 1, Units: 1, Inbox: 1, FollowUps: 1, Due: 1}
	expect(f.lead, want)
	peer := f.lead
	if err := f.owner.QueryRow(ctx, `INSERT INTO users (tenant_id,name,email,role)
		VALUES($1,'Other lead','other-lead@example.test','lead') RETURNING id`, f.lead.TenantID.String()).Scan(&peer.UserID); err != nil {
		t.Fatal(err)
	}
	other := want
	other.Inbox = 0
	expect(peer, other)
	foreign := f.other
	foreign.Role = auth.Lead
	expect(foreign, domain.OfficeOverview{})
	fixID, _ := domain.ParseFixRecordID("01999724-7596-7707-8a20-fd53f31d5d08")
	fix, _, err := f.app.CloseFix(ctx, f.tech, domain.FixClose{SessionID: sid,
		Fix: domain.FixInput{ID: fixID, RootCause: "Loose mount", Action: "Secured mount"}}, "close")
	if err != nil {
		t.Fatal(err)
	}
	want = domain.OfficeOverview{Unreviewed: 1, UnitGaps: 1, Units: 1}
	expect(f.lead, want)
	if _, err := f.app.ReviewFix(ctx, f.lead, domain.FixReview{ID: fixID, Version: fix.Version, Note: "Reviewed"}, "review"); err != nil {
		t.Fatal(err)
	}
	want.Unreviewed = 0
	expect(f.lead, want)
}
