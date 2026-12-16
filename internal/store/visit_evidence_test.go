package store_test

import (
	"crypto/sha256"
	"errors"
	"fmt"
	"testing"
	"time"

	"github.com/nyashahama/ductdelta-app/internal/app"
	"github.com/nyashahama/ductdelta-app/internal/auth"
	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/store"
)

func TestVisitEvidenceSeparatesUnsettledUsageAndOrderHistory(t *testing.T) {
	ctx := t.Context()
	f := openFieldTest(t)
	tenant, user := f.tech.TenantID.String(), f.tech.UserID.String()
	id := createFixJob(t, f)
	runSQL(t, ctx, f.owner, `UPDATE assets SET external_ref='U' WHERE tenant_id=$1`, tenant)
	runSQL(t, ctx, f.owner, `UPDATE jobs SET external_ref='W' WHERE id=$1`, id.String())
	runSQL(t, ctx, f.owner, `UPDATE tenants SET time_zone='Africa/Johannesburg' WHERE id=$1`, tenant)
	fixID, _ := domain.ParseFixRecordID(uuidText(t, ctx, f.owner))
	fix, _, err := f.app.CloseFix(ctx, f.tech, domain.FixClose{JobID: id, Fix: domain.FixInput{ID: fixID, RootCause: "Obstructed", Action: "Removed debris"}}, "closed")
	if err != nil {
		t.Fatal(err)
	}
	minutes := 11
	if _, err = f.app.ReviewFix(ctx, f.lead, domain.FixReview{ID: fixID, Version: fix.Version, Minutes: &minutes, Note: "Private note"}, "check"); err != nil {
		t.Fatal(err)
	}
	job, err := f.app.Job(ctx, f.lead, id)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = f.app.ReopenJob(ctx, f.lead, domain.JobAction{ID: id, Version: job.Version, ReopenKind: domain.ReopenSameFault}, "Same issue reported", "reopen"); err != nil {
		t.Fatal(err)
	}
	sid := uuidText(t, ctx, f.owner)
	runSQL(t, ctx, f.owner, `INSERT INTO sessions(id,tenant_id,job_id,started_by,status) VALUES ($1,$2,$3,$4,'abandoned')`, sid, tenant, id.String(), user)
	runSQL(t, ctx, f.owner, `INSERT INTO session_events(id,tenant_id,session_id,seq,actor,actor_user_id,kind,payload)
        VALUES(uuidv7(),$1,$2,1,'brain',null,'step_card','{"v":1}'),(uuidv7(),$1,$2,2,'tech',$3,'conclusion_accepted','{"v":1}')`, tenant, sid, user)
	runSQL(t, ctx, f.owner, `INSERT INTO lead_requests(tenant_id,id,session_id,requested_by,recipient_id,question)
        VALUES($1,uuidv7(),$2,$3,$4,'Private question')`, tenant, sid, user, f.lead.UserID.String())
	runSQL(t, ctx, f.owner, `INSERT INTO llm_calls(tenant_id,session_id,purpose,model,input_tokens,output_tokens,cost_usd,latency_ms)
        SELECT $1,$2,'step','synthetic',1,1,cost,1 FROM (VALUES(0.432109),(0.4))v(cost)`, tenant, sid)
	runSQL(t, ctx, f.owner, `INSERT INTO model_call_reservations(tenant_id,session_id,maximum_usd,purpose) VALUES ($1,$2,2,'step')`, tenant, sid)
	runSQL(t, ctx, f.owner, `INSERT INTO jobs(id,tenant_id,external_ref,source) VALUES (uuidv7(),$1,'W','import')`, f.other.TenantID.String())
	repo := store.NewTenantData(f.pool, nil)
	now := time.Now().In(time.FixedZone("local", 2*60*60))
	period := domain.VisitRange{From: now.AddDate(0, 0, -1).Format(time.DateOnly), Through: now.Format(time.DateOnly), HistoryThrough: now.Format(time.DateOnly)}
	if _, err := repo.VisitEvidence(ctx, f.lead, period, []string{"W"}); !errors.Is(err, domain.ErrForbidden) {
		t.Fatalf("lead access: %v", err)
	}
	admin := f.lead
	admin.Role = auth.Admin
	e, err := repo.VisitEvidence(ctx, admin, period, []string{"W"})
	if err != nil {
		t.Fatal(err)
	}
	if len(e.Jobs) != 1 || e.Jobs[0].ID != id || e.Jobs[0].Unit != "U" || e.Now.Location().String() != "Africa/Johannesburg" || len(e.Sessions) != 1 || len(e.Fixes) != 1 || len(e.Reopened) != 1 {
		t.Fatalf("missing or leaked records: %+v", e)
	}
	s := e.Sessions[0]
	if s.Calls != 2 || s.Micros != 832109 || s.Unsettled != 1 || s.Started.IsZero() || !s.Abandoned || !s.Card || s.Accepted == nil || s.Requests != 1 {
		t.Fatalf("inflated joins, absent work or lost usage: %+v", s)
	}
	if e.Reopened[0].Fix != fix.ID || e.Reopened[0].Kind != domain.ReopenSameFault || e.Fixes[0].Minutes != 11 || e.Fixes[0].MissingMinutes != 0 || e.Fixes[0].Source != domain.OutcomeLead {
		t.Fatalf("unmatched review and callback: %+v", e)
	}
}

func TestVisitComparisonAuditsDigestWithoutStoringPrivateInput(t *testing.T) {
	f := openFieldTest(t)
	ctx := t.Context()
	service := app.NewTenantData(store.NewTenantData(f.pool, nil), nil)
	data := []byte("visit_ref,external_ref,asset_external_ref,opened_at,closed_at,family,difficulty,eligible,return_of,relation\nPrivate-Reference,EXT,UNIT,2025-01-01T12:00:00Z,,Fan,routine,yes,,unknown\n")
	dates := domain.VisitRange{From: "2025-01-01", Through: "2025-01-02", HistoryThrough: "2025-01-02", Complete: true, Expected: 1}
	if _, err := service.CompareVisits(ctx, f.lead, dates, data, "lead"); !errors.Is(err, domain.ErrForbidden) {
		t.Fatalf("lead comparison: %v", err)
	}
	admin := f.lead
	admin.Role = auth.Admin
	runSQL(t, ctx, f.owner, "UPDATE users SET role='admin' WHERE id=$1", admin.UserID.String())
	for range 2 {
		result, err := service.CompareVisits(ctx, admin, dates, data, "read")
		if err != nil || result.Eligible != 1 || result.Digest != fmt.Sprintf("%x", sha256.Sum256(data)) {
			t.Fatalf("%+v %v", result, err)
		}
	}
	var count, jobs int
	err := f.owner.QueryRow(ctx, `SELECT count(*),(SELECT count(*) FROM jobs) FROM audit_log WHERE action='visits_compared'
        AND detail->>'source_sha256'=$1 AND detail->>'eligible'='1' AND detail::text NOT LIKE '%Private-Reference%'`, fmt.Sprintf("%x", sha256.Sum256(data))).Scan(&count, &jobs)
	if err != nil || count != 2 || jobs != 0 {
		t.Fatalf("audit=%d jobs=%d %v", count, jobs, err)
	}
}
