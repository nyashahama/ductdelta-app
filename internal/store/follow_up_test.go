package store_test

import (
	"errors"
	"testing"

	"github.com/nyashahama/ductdelta-app/internal/domain"
)

func TestFollowUpStaysOpenAndProtectsTheCurrentAssignment(t *testing.T) {
	f := openFieldTest(t)
	ctx := t.Context()
	id, _ := domain.ParseJobID("01999724-7596-7707-8a20-fd53f31d5cb1")
	job, _, err := f.app.CreateJob(ctx, f.tech, domain.JobInput{ID: id}, "create")
	if err != nil {
		t.Fatal(err)
	}
	key, _ := domain.ParseIdempotencyKey("01999724-7596-7707-8a20-fd53f31d5cb2")
	action := domain.JobAction{ID: id, Version: job.Version, Key: key}
	input := domain.FollowUpInput{Result: "awaiting_part", Summary: "Cooling unavailable", NextAction: "Order replacement", OwnerID: f.tech.UserID, UpdateBy: "2099-04-21"}
	for _, bad := range []string{"", "2000-02-01", "2027-02-29"} {
		invalid := input
		invalid.UpdateBy = bad
		if _, err := f.app.SaveFollowUp(ctx, f.tech, action, invalid, "invalid"); !errors.Is(err, domain.ErrValidation) {
			t.Fatalf("date %s: %v", bad, err)
		}
	}
	saved, err := f.app.SaveFollowUp(ctx, f.tech, action, input, "first")
	if err != nil || saved.Status != domain.JobOpen || saved.Version != job.Version+1 {
		t.Fatalf("save: %+v %v", saved, err)
	}
	if replay, err := f.app.SaveFollowUp(ctx, f.tech, action, input, "retry"); err != nil || replay.Version != saved.Version {
		t.Fatalf("retry: %+v %v", replay, err)
	}
	state, err := f.app.FollowUp(ctx, f.tech, id)
	if err != nil || state.Pending == nil || state.Pending.FollowUpInput != input || state.Pending.OwnerName == "" {
		t.Fatalf("read: %+v %v", state, err)
	}
	if _, err = f.app.FollowUp(ctx, f.other, id); !errors.Is(err, domain.ErrNotFound) {
		t.Fatalf("other tenant: %v", err)
	}
	if _, err = f.app.PendingFollowUps(ctx, f.tech, 0); !errors.Is(err, domain.ErrForbidden) {
		t.Fatalf("tech list: %v", err)
	}
	if list, err := f.app.PendingFollowUps(ctx, f.lead, 0); err != nil || len(list) != 1 || list[0].JobID != id {
		t.Fatalf("lead list: %+v %v", list, err)
	}
	key2, _ := domain.ParseIdempotencyKey("01999724-7596-7707-8a20-fd53f31d5cb3")
	stale := action
	stale.Key = key2
	if _, err = f.app.SaveFollowUp(ctx, f.lead, stale, input, "stale"); !errors.Is(err, domain.ErrVersionMismatch) {
		t.Fatalf("stale %v", err)
	}
	stale.Version = saved.Version
	input.OwnerID = f.other.UserID
	if _, err = f.app.SaveFollowUp(ctx, f.lead, stale, input, "foreign"); !errors.Is(err, domain.ErrValidation) {
		t.Fatalf("other owner: %v", err)
	}
	input.OwnerID = f.lead.UserID
	updated, err := f.app.SaveFollowUp(ctx, f.lead, stale, input, "lead")
	if err != nil {
		t.Fatal(err)
	}
	reassigned, err := f.app.UpdateJob(ctx, f.lead, domain.JobUpdate{JobAction: domain.JobAction{ID: id, Version: updated.Version}, AssignedTo: &f.lead.UserID})
	if err != nil {
		t.Fatal(err)
	}
	input.OwnerID = f.tech.UserID
	if _, err = f.app.SaveFollowUp(ctx, f.tech, action, input, "lost"); !errors.Is(err, domain.ErrNotFound) {
		t.Fatalf("replayed after transfer: %v", err)
	}
	if _, err = f.owner.Exec(ctx, "UPDATE users SET active=false,deactivated_at=now() WHERE id=$1", f.tech.UserID.String()); err != nil {
		t.Fatal(err)
	}
	stale.Version = reassigned.Version
	stale.Key, _ = domain.ParseIdempotencyKey("01999724-7596-7707-8a20-fd53f31d5cb4")
	if _, err = f.app.SaveFollowUp(ctx, f.lead, stale, input, "inactive"); !errors.Is(err, domain.ErrValidation) {
		t.Fatalf("inactive owner: %v", err)
	}
	if _, err = f.app.CancelJob(ctx, f.lead, domain.JobAction{ID: id, Version: reassigned.Version}, "cancel"); err != nil {
		t.Fatal(err)
	}
	if list, err := f.app.PendingFollowUps(ctx, f.lead, 0); err != nil || len(list) != 0 {
		t.Fatalf("cancel: %+v %v", list, err)
	}
	var n int
	if err := f.owner.QueryRow(ctx, "SELECT count(*) FROM audit_log WHERE action='follow_up_saved' AND subject_id=$1", id.String()).Scan(&n); err != nil || n != 2 {
		t.Fatalf("audit: %d %v", n, err)
	}
}

func TestFollowUpDeadlineUsesCompanyDay(t *testing.T) {
	f := openFieldTest(t)
	ctx := t.Context()
	id, _ := domain.ParseJobID("01999724-7596-7707-8a20-fd53f31d5cb1")
	job, _, err := f.app.CreateJob(ctx, f.tech, domain.JobInput{ID: id}, "create")
	if err != nil {
		t.Fatal(err)
	}
	// Cross a date boundary without changing the server clock or the saved plan.
	companyDay := func(zone string) string {
		t.Helper()
		var day string
		err := f.owner.QueryRow(ctx, `UPDATE tenants SET time_zone=$2 WHERE id=$1
			RETURNING (now() AT TIME ZONE time_zone)::date::text`, f.tech.TenantID.String(), zone).Scan(&day)
		if err != nil {
			t.Fatal(err)
		}
		return day
	}
	plan := domain.FollowUpInput{
		Result: "awaiting_part", Summary: "Fan stopped", NextAction: "Confirm delivery",
		OwnerID: f.tech.UserID, UpdateBy: companyDay("Pacific/Pago_Pago"),
	}
	key, _ := domain.ParseIdempotencyKey("01999724-7596-7707-8a20-fd53f31d5cb2")
	save := func() {
		t.Helper()
		job, err = f.app.SaveFollowUp(ctx, f.tech, domain.JobAction{ID: id, Version: job.Version, Key: key}, plan, "plan")
		if err != nil {
			t.Fatal(err)
		}
	}
	check := func(overdue bool) {
		t.Helper()
		got, err := f.app.FollowUp(ctx, f.tech, id)
		if err != nil || got.Pending == nil || got.Pending.Overdue != overdue || got.Pending.FollowUpInput != plan {
			t.Fatalf("field plan, want overdue=%t: %+v, %v", overdue, got.Pending, err)
		}
		queue, err := f.app.PendingFollowUps(ctx, f.lead, 0)
		if err != nil || len(queue) != 1 || queue[0] != *got.Pending {
			t.Fatalf("office queue: %+v, %v", queue, err)
		}
	}
	save()
	check(false)
	today := companyDay("Pacific/Kiritimati")
	check(true)
	key, _ = domain.ParseIdempotencyKey("01999724-7596-7707-8a20-fd53f31d5cb3")
	plan.UpdateBy = today
	save()
	check(false)
}

func TestPendingVisitCannotMoveToAnotherUnit(t *testing.T) {
	f := openFieldTest(t)
	ctx := t.Context()
	id := createFixJob(t, f)
	job, err := f.app.Job(ctx, f.tech, id)
	if err != nil {
		t.Fatal(err)
	}
	key, _ := domain.ParseIdempotencyKey("01999724-7596-7707-8a20-fd53f31d5cb2")
	plan := domain.FollowUpInput{Result: "awaiting_part", Summary: "Waiting for fan", NextAction: "Order fan", OwnerID: f.tech.UserID, UpdateBy: "2099-04-21"}
	saved, err := f.app.SaveFollowUp(ctx, f.tech, domain.JobAction{ID: id, Version: job.Version, Key: key}, plan, "planned")
	if err != nil {
		t.Fatal(err)
	}
	site, _ := domain.ParseSiteID("01999724-7596-7707-8a20-fd53f31d5d01")
	unit := mustAssetID(t, "01999724-7596-7707-8a20-fd53f31d5d22")
	scan := domain.AssetInput{ID: unit, SiteID: site, ManufacturerText: "Trane", ModelText: "Replacement"}
	action := domain.JobAction{ID: id, Version: saved.Version}
	if _, err := f.app.ConfirmAssetForJob(ctx, f.tech, action, scan); !errors.Is(err, domain.ErrInvalidTransition) {
		t.Fatalf("replaced the unit on a planned visit through a scan: %v", err)
	}
	if _, _, err := f.app.CreateAsset(ctx, f.tech, scan); err != nil {
		t.Fatal(err)
	}
	if _, err := f.app.UpdateJob(ctx, f.lead, domain.JobUpdate{JobAction: action, AssetID: &unit}); !errors.Is(err, domain.ErrInvalidTransition) {
		t.Fatalf("moved the pending visit through a job edit: %v", err)
	}
	if _, err := f.app.UpdateJob(ctx, f.lead, domain.JobUpdate{JobAction: action, AssignedTo: &f.lead.UserID}); err != nil {
		t.Fatalf("transfer the visit to a different technician: %v", err)
	}
	state, err := f.app.FollowUp(ctx, f.lead, id)
	if err != nil || state.Pending == nil || state.Pending.FollowUpInput != plan {
		t.Fatalf("transfer changed the customer commitment: %+v, %v", state, err)
	}

	// A visit awaiting identification can still get its first unit.
	unlinked, _ := domain.ParseJobID("01999724-7596-7707-8a20-fd53f31d5cb1")
	open, _, err := f.app.CreateJob(ctx, f.tech, domain.JobInput{ID: unlinked}, "unlinked")
	if err != nil {
		t.Fatal(err)
	}
	key, _ = domain.ParseIdempotencyKey("01999724-7596-7707-8a20-fd53f31d5cb3")
	saved, err = f.app.SaveFollowUp(ctx, f.tech, domain.JobAction{ID: unlinked, Version: open.Version, Key: key}, plan, "pending")
	if err != nil {
		t.Fatal(err)
	}
	action = domain.JobAction{ID: unlinked, Version: saved.Version}
	if _, err := f.app.UpdateJob(ctx, f.tech, domain.JobUpdate{JobAction: action, AssetID: &unit}); err != nil {
		t.Fatalf("first unit: %v", err)
	}
}
