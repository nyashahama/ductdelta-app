package store_test

import (
	"context"
	"errors"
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
	if err := store.FinalizeTenantOffboarding(ctx, cluster.OwnerDSN, id, "Synthetic tenant", purger); err != nil {
		t.Fatal(err)
	}
	if err := owner.QueryRow(ctx, "SELECT EXISTS(SELECT FROM tenants WHERE id=$1)", key).Scan(&exists); err != nil || exists {
		t.Fatalf("tenant survived completed purge: %t, %v", exists, err)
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
