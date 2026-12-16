package store_test

import (
	"errors"
	"testing"

	"github.com/nyashahama/ductdelta-app/internal/app"
	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/store"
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
	day := domain.JobFilter{View: domain.JobDay, Mine: true, Query: "WO-105", Limit: 20, Details: true}
	jobs, err := f.app.Jobs(ctx, f.tech, day)
	if err != nil || len(jobs) != 1 || jobs[0].ID != id {
		t.Fatalf("tech day = %+v %v", jobs, err)
	}
	if a := jobs[0].Details.Assignee; a == nil || a.ID != f.tech.UserID || !a.Active || a.Name != "Synthetic user" {
		t.Fatalf("assignee = %+v", a)
	}
	order, err := f.app.JobDetail(ctx, f.lead, id)
	if err != nil || order.Assignee == nil || *order.Assignee != *jobs[0].Details.Assignee {
		t.Fatalf("assignment mismatch: %+v %v", order.Assignee, err)
	}
	if jobs, err := f.app.Jobs(ctx, f.lead, day); err != nil || len(jobs) != 0 {
		t.Fatalf("office day = %+v %v", jobs, err)
	}
	if jobs, err := f.app.Jobs(ctx, f.other, day); err != nil || len(jobs) != 0 {
		t.Fatalf("foreign day = %+v %v", jobs, err)
	}
	byName := domain.JobFilter{Query: "SYNTHETIC USER", Limit: 20}
	if jobs, err := f.app.Jobs(ctx, f.lead, byName); err != nil || len(jobs) != 2 {
		t.Fatalf("office search by technician = %+v %v", jobs, err)
	}
	if jobs, err := f.app.Jobs(ctx, f.other, byName); err != nil || len(jobs) != 0 {
		t.Fatalf("foreign search by technician = %+v %v", jobs, err)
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

func TestOfficeSetupCoverage(t *testing.T) {
	f := openFieldTest(t)
	ctx := t.Context()
	seedServiceFixture(t, ctx, f.owner, "Different company")
	if _, err := f.app.OfficeSetup(ctx, f.tech, domain.AssetID{}, false); !errors.Is(err, domain.ErrForbidden) {
		t.Fatalf("tech saw setup: %v", err)
	}
	data, err := f.app.OfficeSetup(ctx, f.lead, domain.AssetID{}, false)
	if err != nil || data.Technicians != 1 || data.Leads != 1 || data.Assigned != 0 || data.Manuals != 0 || len(data.Units) != 0 {
		t.Fatalf("fresh company = %+v %v", data, err)
	}
	fixture := createFixJob(t, f)
	job, err := f.app.Job(ctx, f.tech, fixture)
	if err != nil {
		t.Fatal(err)
	}
	var linked domain.EquipmentModelID
	for _, prefix := range []string{"Y", "YS"} {
		id, _ := domain.ParseEquipmentModelID(uuidText(t, ctx, f.owner))
		_, _, err := f.app.CreateEquipmentModel(ctx, f.lead, domain.EquipmentModelInput{EquipmentModel: domain.EquipmentModel{ID: id, Manufacturer: "Trane", Family: prefix, Kind: "rooftop"}, ModelPattern: "^" + prefix})
		if err != nil {
			t.Fatal(err)
		}
		linked = id
	}
	data, err = f.app.OfficeSetup(ctx, f.lead, domain.AssetID{}, true)
	if err != nil || len(data.Units) != 1 || len(data.Units[0].Matches) != 2 || data.Units[0].Linked != "" || data.Assigned != 1 {
		t.Fatalf("matching families = %+v %v", data, err)
	}
	if _, err := f.app.UpdateAsset(ctx, f.lead, domain.AssetUpdate{ID: *job.AssetID, Version: data.Units[0].Version, EquipmentModelID: domain.FieldChange[domain.EquipmentModelID]{Present: true, Value: &linked}}); err != nil {
		t.Fatal(err)
	}
	data, err = f.app.OfficeSetup(ctx, f.lead, domain.AssetID{}, true)
	if err != nil || len(data.Units) != 1 || data.Units[0].Linked != "YS" || data.Units[0].Ready != 0 {
		t.Fatalf("manual gap = %+v %v", data, err)
	}
	for i, kind := range []string{"service", "parts", "service"} {
		runSQL(t, ctx, f.owner, `WITH upload AS (
			INSERT INTO uploads(key,tenant_id,kind,content_type,bytes,sha256,uploaded_by)
			VALUES ($1, $2, 'manual', 'application/pdf', 20, sha256(convert_to($1,'UTF8')),$3)
			RETURNING *
		), manual AS (
			INSERT INTO documents(id,tenant_id,title,kind,blob_key,sha256,uploaded_by,status,page_count)
			SELECT uuidv7(),tenant_id,key,$4,key,sha256,uploaded_by,'ready',1 FROM upload
			RETURNING *
		) INSERT INTO document_models(tenant_id,document_id,equipment_model_id) SELECT tenant_id,id,$5 FROM manual`,
			"t/"+f.lead.TenantID.String()+"/uploads/"+uuidText(t, ctx, f.owner), f.lead.TenantID.String(), f.lead.UserID.String(), kind, linked.String())
		data, err = f.app.OfficeSetup(ctx, f.lead, domain.AssetID{}, false)
		if err != nil || len(data.Units) != 1 || data.Units[0].LinkedID != linked || data.Units[0].CompareRevisions != (i == 2) {
			t.Fatalf("after %d manuals: %+v, %v", i+1, data.Units, err)
		}
	}
}

func TestManualUploadResolvesOnlyAnAuthorizedFamily(t *testing.T) {
	f := openFieldTest(t)
	ctx := t.Context()
	id, _ := domain.ParseEquipmentModelID(uuidText(t, ctx, f.owner))
	input := domain.EquipmentModelInput{EquipmentModel: domain.EquipmentModel{ID: id, Manufacturer: "Local make", Family: "Series A", Kind: "rooftop"}, ModelPattern: "^SA"}
	model, _, err := f.app.CreateEquipmentModel(ctx, f.lead, input)
	if err != nil {
		t.Fatal(err)
	}
	library := app.NewLibrary(store.NewLibraryStore(f.pool, nil), nil)
	if got, err := library.UploadModel(ctx, f.lead, id); err != nil || got.ID != model.ID || got.Family != model.Family {
		t.Fatalf("selected = %+v %v", got, err)
	}
	if _, err := library.UploadModel(ctx, f.tech, id); !errors.Is(err, domain.ErrForbidden) {
		t.Fatalf("tech = %v", err)
	}
	other := f.other
	other.Role = f.lead.Role
	if _, err := library.UploadModel(ctx, other, id); !errors.Is(err, domain.ErrNotFound) {
		t.Fatalf("unrelated lead = %v", err)
	}
}
