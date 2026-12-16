package store_test

import (
	"bytes"
	"context"
	"crypto/sha256"
	"errors"
	"strings"
	"testing"

	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/store"
	"github.com/nyashahama/ductdelta-app/internal/testkit"
)

func TestFinalizeTenantOffboarding(t *testing.T) {
	ctx := t.Context()
	cluster := testkit.StartPostgres(t)
	if err := store.MigrateUp(ctx, cluster.OwnerDSN); err != nil {
		t.Fatal(err)
	}
	owner := connectOwner(t, ctx, cluster.OwnerDSN)
	key := uuidText(t, ctx, owner)
	runSQL(t, ctx, owner, `INSERT INTO tenants(id,name) VALUES ($1,'Synthetic tenant')`, key)
	id, _ := domain.ParseTenantID(key)
	purger := &offboardPurger{err: errors.New("synthetic storage failure")}
	if err := store.FinalizeTenantOffboarding(ctx, cluster.OwnerDSN, id, "Synthetic tenant", purger); err == nil || purger.tenant != "" {
		t.Fatalf("active tenant storage deletion: %v, %q", err, purger.tenant)
	}
	if err := store.MarkOffboarding(ctx, cluster.OwnerDSN, id, "Synthetic tenant", "signed-case-1"); err != nil {
		t.Fatal(err)
	}
	if err := store.FinalizeTenantOffboarding(ctx, cluster.OwnerDSN, id, "Wrong name", purger); err == nil || purger.tenant != "" {
		t.Fatalf("wrong confirmation storage deletion: %v, %q", err, purger.tenant)
	}
	if err := store.FinalizeTenantOffboarding(ctx, cluster.OwnerDSN, id, "Synthetic tenant", purger); err == nil || purger.tenant != "" {
		t.Fatalf("deletion without a final export disposition = %v, %q", err, purger.tenant)
	}
	if _, err := owner.Exec(ctx, "SELECT delete_tenant($1)", key); err == nil {
		t.Fatal("owner SQL finalized offboarding without a handoff")
	}
	receipt := store.OffboardingDisposition{Kind: "declined", EvidenceRef: "owner-decline-1"}
	if err := store.RecordOffboardingDisposition(ctx, cluster.OwnerDSN, id, "Synthetic tenant", "signed-case-1", receipt); err != nil {
		t.Fatal(err)
	}
	if err := store.FinalizeTenantOffboarding(ctx, cluster.OwnerDSN, id, "Synthetic tenant", purger); !errors.Is(err, purger.err) || purger.tenant != key {
		t.Fatalf("partial deletion = %v, %q", err, purger.tenant)
	}
	var exists bool
	if err := owner.QueryRow(ctx, "SELECT EXISTS(SELECT FROM tenants WHERE id=$1)", key).Scan(&exists); err != nil || !exists {
		t.Fatalf("storage failure deleted tenant: %t, %v", exists, err)
	}
	user := uuidText(t, ctx, owner)
	runSQL(t, ctx, owner, `INSERT INTO users(id,tenant_id,name,email,role) VALUES ($1,$2,'Synthetic admin','offboard@example.test','admin')`, user, key)
	workOrder := uuidText(t, ctx, owner)
	runSQL(t, ctx, owner, "INSERT INTO jobs(id,tenant_id,assigned_to,created_by) VALUES($1,$2,$3,$3)", workOrder, key, user)
	runSQL(t, ctx, owner, `INSERT INTO job_follow_ups(tenant_id,job_id,job_version,result,summary,next_action,owner_id,update_by,recorded_by)
 VALUES($1,$2,1,'awaiting_part','Still down','Get fan',$3,current_date,$3)`, key, workOrder, user)
	lead, visit := uuidText(t, ctx, owner), uuidText(t, ctx, owner)
	runSQL(t, ctx, owner, `INSERT INTO users(id,tenant_id,name,email,role) VALUES($1,$2,'Synthetic lead','lead-purge@example.test','lead')`, lead, key)
	runSQL(t, ctx, owner, `INSERT INTO manual_contacts(tenant_id,user_id) VALUES($1,$2)`, key, lead)
	runSQL(t, ctx, owner, `INSERT INTO sessions(id,tenant_id,job_id,started_by) VALUES($1,$2,$3,$4)`, visit, key, workOrder, user)
	runSQL(t, ctx, owner, `INSERT INTO lead_requests(id,tenant_id,session_id,requested_by,recipient_id,question)
    VALUES(uuidv7(),$1,$2,$3,$4,'Confirm reading')`, key, visit, user, lead)
	runSQL(t, ctx, owner, `WITH s AS (
	 INSERT INTO sites(id,tenant_id,name) VALUES (uuidv7(),$1,'Synthetic') RETURNING id
	), a AS (
	 INSERT INTO assets(id,tenant_id,site_id,manufacturer_text,model_text) SELECT uuidv7(),$1,id,'Synthetic','Bench' FROM s RETURNING id
	), f AS (
	 INSERT INTO fix_records(id,tenant_id,job_id,asset_id,symptom,root_cause,action,confirmed_by,editable_until)
	 SELECT uuidv7(),$1,$2,id,'Noise','Mount','Secured',$3,now() FROM a RETURNING id
	)
	INSERT INTO fix_reviews(tenant_id,fix_record_id,fix_version,reviewed_by,note,team_note,minutes)
	 SELECT $1,id,1,$4,'Private evidence','Thanks',7 FROM f`, key, workOrder, user, lead)
	upload := "t/" + key + "/uploads/" + uuidText(t, ctx, owner)
	runSQL(t, ctx, owner, `INSERT INTO uploads(key,tenant_id,kind,content_type,bytes,uploaded_by) VALUES ($1,$2,'photo','image/png',10,$3)`, upload, key, user)
	purger.tenant = ""
	if err := store.FinalizeTenantOffboarding(ctx, cluster.OwnerDSN, id, "Synthetic tenant", purger); err == nil || purger.tenant != "" {
		t.Fatalf("active upload URL did not block object deletion: %v, %q", err, purger.tenant)
	}
	runSQL(t, ctx, owner, `UPDATE uploads SET created_at=now()-interval '11 minutes' WHERE key=$1`, upload)
	runSQL(t, ctx, owner, `INSERT INTO river.river_job(kind,queue,state,args) VALUES ('run_export','data','running',jsonb_build_object('tenant_id',$1::text))`, key)
	if err := store.FinalizeTenantOffboarding(ctx, cluster.OwnerDSN, id, "Synthetic tenant", purger); err == nil || purger.tenant != "" {
		t.Fatalf("running job did not block object deletion: %v, %q", err, purger.tenant)
	}
	runSQL(t, ctx, owner, `UPDATE river.river_job SET state='available' WHERE kind='run_export'`)
	purger.err = nil

	original := "t/" + key + "/uploads/" + uuidText(t, ctx, owner)
	photo := originalPNGFixture(t)
	runSQL(t, ctx, owner, `INSERT INTO uploads(key,tenant_id,kind,content_type,bytes,uploaded_by,created_at,referenced_at)
		VALUES ($1,$2,'photo','image/png',$4,$3,now()-interval '11 minutes',now())`, original, key, user, len(photo))
	if err := store.FinalizeTenantOffboarding(ctx, cluster.OwnerDSN, id, "Synthetic tenant", purger); err == nil || purger.tenant != "" {
		t.Fatalf("offboarding called the tenant purge before archiving a referenced photo: %v, %q", err, purger.tenant)
	}
	backupDSN := enableArchiveOperator(t, cluster, owner)
	primary := &libraryObjects{data: map[string][]byte{original: photo}}
	typical := newArchiveFixture(t, primary, false)
	if count, err := store.ArchiveOriginals(ctx, backupDSN, 10, typical.Copy); err == nil || count != 0 {
		t.Fatalf("legacy no-digest photo automatically got archived = %d, %v", count, err)
	}
	if verified, err := storedSource(ctx, owner, original); err != nil || verified {
		t.Fatalf("failed copy changed the persisted request: verified=%t, error=%v", verified, err)
	}
	if err := store.FinalizeTenantOffboarding(ctx, cluster.OwnerDSN, id, "Synthetic tenant", purger); err == nil || purger.tenant != "" {
		t.Fatalf("archive failure did not hold offboarding: %v, %q", err, purger.tenant)
	}
	operator := newArchiveFixture(t, primary, true)
	if count, err := store.ArchiveOriginals(ctx, backupDSN, 10, operator.Copy); err != nil || count != 1 {
		t.Fatalf("archive verified legacy photo = %d, %v", count, err)
	}
	var observed bool
	var digest []byte
	want := sha256.Sum256(photo)
	if err := owner.QueryRow(ctx, `SELECT a.digest_observed,u.sha256 FROM source_archives a JOIN uploads u ON u.key=a.source_key
		WHERE a.source_key=$1`, original).Scan(&observed, &digest); err != nil || !observed || !bytes.Equal(digest, want[:]) {
		t.Fatalf("legacy verification evidence: observed=%t, digest=%x, error=%v", observed, digest, err)
	}
	// A six-day-old copy cannot authorize a first removal under the 35-day lock.
	runSQL(t, ctx, owner, `UPDATE source_archives SET requested_at=now()-interval '6 days' WHERE source_key=$1`, original)
	if err := store.FinalizeTenantOffboarding(ctx, cluster.OwnerDSN, id, "Synthetic tenant", purger); err == nil || purger.tenant != "" {
		t.Fatalf("stale archive released the first offboarding attempt: %v, %q", err, purger.tenant)
	}
	if err := primary.Delete(ctx, original); err != nil {
		t.Fatal(err)
	}
	if count, err := store.ArchiveOriginals(ctx, backupDSN, 10, operator.Copy); err == nil || count != 0 {
		t.Fatalf("used a prior archive without a prior release = %d, %v", count, err)
	}
	if err := primary.Put(ctx, original, "image/png", photo); err != nil {
		t.Fatal(err)
	}
	if count, err := store.ArchiveOriginals(ctx, backupDSN, 10, operator.Copy); err != nil || count != 1 {
		t.Fatalf("renew stale archive = %d, %v", count, err)
	}
	purger.err = errors.New("could not start physical purge")
	if err := store.FinalizeTenantOffboarding(ctx, cluster.OwnerDSN, id, "Synthetic tenant", purger); !errors.Is(err, purger.err) {
		t.Fatalf("first physical purge failed = %v", err)
	}
	runSQL(t, ctx, owner, `UPDATE source_archives SET requested_at=now()-interval '6 days' WHERE source_key=$1`, original)
	purger.tenant, purger.err = "", nil
	if err := store.FinalizeTenantOffboarding(ctx, cluster.OwnerDSN, id, "Synthetic tenant", purger); err == nil || purger.tenant != "" {
		t.Fatalf("stale released receipt let offboarding delete a still-present original: %v, %q", err, purger.tenant)
	}
	if _, err := primary.Head(ctx, original); err != nil {
		t.Fatalf("original missing before a fresh receipt: %v", err)
	}
	if err := primary.Put(ctx, original, "image/png", bytes.Repeat([]byte("x"), len(photo))); err != nil {
		t.Fatal(err)
	}
	if count, err := store.ArchiveOriginals(ctx, backupDSN, 10, operator.Copy); err == nil || count != 0 {
		t.Fatalf("a corrupt primary was hidden by a prior archive = %d, %v", count, err)
	}
	if err := primary.Put(ctx, original, "image/png", photo); err != nil {
		t.Fatal(err)
	}
	if count, err := store.ArchiveOriginals(ctx, backupDSN, 10, operator.Copy); err != nil || count != 1 {
		t.Fatalf("renew stale release from primary = %d, %v", count, err)
	}
	var generation, destination string
	if err := owner.QueryRow(ctx, `SELECT id::text,destination FROM source_archives WHERE source_key=$1`, original).Scan(&generation, &destination); err != nil {
		t.Fatal(err)
	}
	purger.err = errors.New("interrupted after removing original")
	if err := store.FinalizeTenantOffboarding(ctx, cluster.OwnerDSN, id, "Synthetic tenant", purger); !errors.Is(err, purger.err) {
		t.Fatalf("interrupted physical purge = %v", err)
	}
	if err := primary.Delete(ctx, original); err != nil {
		t.Fatal(err)
	}
	runSQL(t, ctx, owner, `UPDATE source_archives SET requested_at=now()-interval '6 days' WHERE source_key=$1`, original)
	purger.tenant, purger.err = "", nil
	if err := store.FinalizeTenantOffboarding(ctx, cluster.OwnerDSN, id, "Synthetic tenant", purger); err == nil || purger.tenant != "" {
		t.Fatalf("partial purge bypassed the fresh receipt: %v, %q", err, purger.tenant)
	}
	_, previousKey, _ := strings.Cut(destination, "/archive/")
	if err := operator.backup.Delete(ctx, previousKey); err != nil {
		t.Fatal(err)
	}
	if count, err := store.ArchiveOriginals(ctx, backupDSN, 10, operator.Copy); err == nil || count != 0 {
		t.Fatalf("a missing prior object got a fresh receipt = %d, %v", count, err)
	}
	if err := operator.backup.Put(ctx, previousKey, "image/png", bytes.Repeat([]byte("x"), len(photo))); err != nil {
		t.Fatal(err)
	}
	if count, err := store.ArchiveOriginals(ctx, backupDSN, 10, operator.Copy); err == nil || count != 0 {
		t.Fatalf("a corrupt prior object got a fresh receipt = %d, %v", count, err)
	}
	if err := store.FinalizeTenantOffboarding(ctx, cluster.OwnerDSN, id, "Synthetic tenant", purger); err == nil || purger.tenant != "" {
		t.Fatalf("unverified fallback released offboarding: %v, %q", err, purger.tenant)
	}
	if err := operator.backup.Put(ctx, previousKey, "image/png", photo); err != nil {
		t.Fatal(err)
	}
	if count, err := store.ArchiveOriginals(ctx, backupDSN, 10, operator.Copy); err != nil || count != 1 {
		t.Fatalf("renew late partial purge from prior verified copy = %d, %v", count, err)
	}
	if err := store.FinalizeTenantOffboarding(ctx, cluster.OwnerDSN, id, "Synthetic tenant", purger); err != nil {
		t.Fatal(err)
	}
	if err := owner.QueryRow(ctx, "SELECT EXISTS(SELECT FROM tenants WHERE id=$1)", key).Scan(&exists); err != nil || exists {
		t.Fatalf("tenant survived completed purge: %t, %v", exists, err)
	}
	var finalGeneration string
	if err := owner.QueryRow(ctx, `SELECT id::text FROM source_archives WHERE source_key=$1`, original).Scan(&finalGeneration); err != nil || finalGeneration == generation {
		t.Fatalf("partial purge retry did not record a new generation: %s, %v", finalGeneration, err)
	}
	if verified, err := storedSource(ctx, owner, original); err != nil || !verified {
		t.Fatalf("verified receipt did not survive tenant deletion: %t %v", verified, err)
	}
	if err := owner.QueryRow(ctx, `SELECT EXISTS(SELECT FROM river.river_job WHERE args->>'tenant_id'=$1)`, key).Scan(&exists); err != nil || exists {
		t.Fatalf("tenant jobs survived completed purge: %t, %v", exists, err)
	}
}

type offboardPurger struct {
	tenant string
	err    error
}

func (p *offboardPurger) DeleteTenantObjects(_ context.Context, id domain.TenantID) error {
	p.tenant = id.String()
	return p.err
}
