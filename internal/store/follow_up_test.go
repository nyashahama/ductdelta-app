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
