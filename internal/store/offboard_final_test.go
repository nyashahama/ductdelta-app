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
	if err := store.MarkOffboarding(ctx, cluster.OwnerDSN, id, "Synthetic tenant"); err != nil {
		t.Fatal(err)
	}
	if err := store.FinalizeTenantOffboarding(ctx, cluster.OwnerDSN, id, "Wrong name", purger); err == nil || purger.tenant != "" {
		t.Fatalf("wrong confirmation storage deletion: %v, %q", err, purger.tenant)
	}
	if err := store.FinalizeTenantOffboarding(ctx, cluster.OwnerDSN, id, "Synthetic tenant", purger); !errors.Is(err, purger.err) || purger.tenant != key {
		t.Fatalf("partial deletion = %v, %q", err, purger.tenant)
	}
	var exists bool
	if err := owner.QueryRow(ctx, "SELECT EXISTS(SELECT FROM tenants WHERE id=$1)", key).Scan(&exists); err != nil || !exists {
		t.Fatalf("storage failure deleted tenant: %t, %v", exists, err)
	}
	purger.err = nil
	if err := store.FinalizeTenantOffboarding(ctx, cluster.OwnerDSN, id, "Synthetic tenant", purger); err != nil {
		t.Fatal(err)
	}
	if err := owner.QueryRow(ctx, "SELECT EXISTS(SELECT FROM tenants WHERE id=$1)", key).Scan(&exists); err != nil || exists {
		t.Fatalf("tenant survived completed purge: %t, %v", exists, err)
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
