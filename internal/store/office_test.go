package store_test

import (
	"errors"
	"testing"

	"github.com/nyashahama/ductdelta-app/internal/domain"
)

func TestOfficeWorkOrder(t *testing.T) {
	f := openFieldTest(t)
	ctx := t.Context()
	fixture := createFixJob(t, f)
	original, err := f.app.Job(ctx, f.tech, fixture)
	if err != nil {
		t.Fatal(err)
	}
	id, _ := domain.ParseJobID(uuidText(t, ctx, f.owner))
	ref, fault := " WO-105 ", "Fan stopped"
	input := domain.JobInput{ID: id, ExternalRef: &ref, ReportedFault: &fault, AssignedTo: &f.tech.UserID, AssetID: original.AssetID}
	if _, _, err := f.app.CreateJob(ctx, f.tech, input, "unauthorized"); !errors.Is(err, domain.ErrForbidden) {
		t.Fatalf("tech set work reference: %v", err)
	}
	job, created, err := f.app.CreateJob(ctx, f.lead, input, "first")
	if err != nil || !created || job.ExternalRef == nil || *job.ExternalRef != "WO-105" {
		t.Fatalf("create = %+v %v", job, err)
	}
	if _, created, err := f.app.CreateJob(ctx, f.lead, input, "retry"); err != nil || created {
		t.Fatalf("retry: %v", err)
	}
	input.ID, _ = domain.ParseJobID(uuidText(t, ctx, f.owner))
	if _, _, err := f.app.CreateJob(ctx, f.lead, input, "duplicate"); !errors.Is(err, domain.ErrConflict) {
		t.Fatalf("duplicate = %v", err)
	}
	day := domain.JobFilter{View: domain.JobDay, Mine: true, Query: "WO-105", Limit: 20}
	jobs, err := f.app.Jobs(ctx, f.tech, day)
	if err != nil || len(jobs) != 1 || jobs[0].ID != id {
		t.Fatalf("tech day = %+v %v", jobs, err)
	}
	if jobs, err := f.app.Jobs(ctx, f.lead, day); err != nil || len(jobs) != 0 {
		t.Fatalf("office day = %+v %v", jobs, err)
	}
	if jobs, err := f.app.Jobs(ctx, f.other, day); err != nil || len(jobs) != 0 {
		t.Fatalf("foreign day = %+v %v", jobs, err)
	}
	change := domain.JobUpdate{JobAction: domain.JobAction{ID: id, Version: job.Version}, AssignedTo: &f.other.UserID}
	if _, err := f.app.UpdateJob(ctx, f.lead, change); !errors.Is(err, domain.ErrNotFound) {
		t.Fatalf("foreign assignment = %v", err)
	}
	change.AssignedTo = &f.lead.UserID
	runSQL(t, ctx, f.owner, "UPDATE jobs SET status='in_progress' WHERE id=$1", id.String())
	if _, err := f.app.UpdateJob(ctx, f.lead, change); !errors.Is(err, domain.ErrVersionMismatch) {
		t.Fatalf("stale = %v", err)
	}
	change.Version++
	if _, err := f.app.UpdateJob(ctx, f.lead, change); !errors.Is(err, domain.ErrInvalidTransition) {
		t.Fatalf("reassigned active work: %v", err)
	}
}
