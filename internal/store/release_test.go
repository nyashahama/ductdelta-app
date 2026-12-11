package store_test

import (
	"github.com/nyashahama/ductdelta-app/internal/store"
	"github.com/nyashahama/ductdelta-app/internal/testkit"
	"testing"
)

func TestUpgradeAndRollbackAcrossExpandOnlyRelease(t *testing.T) {
	pg := testkit.StartPostgres(t)
	ctx := t.Context()
	if err := store.MigrateUp(ctx, pg.OwnerDSN); err != nil {
		t.Fatal(err)
	}
	owner := connectOwner(t, ctx, pg.OwnerDSN)
	// Simulate a release containing later, independent migrations but not the sweeper.
	runSQL(t, ctx, owner, "DROP FUNCTION diagnosis_sweep_candidates(boolean)")
	runSQL(t, ctx, owner, "DELETE FROM goose_db_version WHERE version_id=8")
	if err := store.MigrateUp(ctx, pg.OwnerDSN); err != nil {
		t.Fatal("upgrade from parallel release", err)
	}
	pool, err := store.OpenPool(ctx, pg.AppDSN, 0, 2)
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	if err := store.Ready(ctx, pool); err != nil {
		t.Fatal(err)
	}
	// A newer owner's expand-only release records the head after migration.
	runSQL(t, ctx, owner, "INSERT INTO goose_db_version(version_id,is_applied) VALUES(90000,true)")
	runSQL(t, ctx, owner, "UPDATE schema_compatibility SET release_head=90000")
	if err := store.Ready(ctx, pool); err != nil {
		t.Fatal("previous binary cannot serve after expand", err)
	}
	if err := store.MigrateUp(ctx, pg.OwnerDSN); err == nil {
		t.Fatal("older migrator changed a newer release")
	}
	runSQL(t, ctx, owner, "UPDATE schema_compatibility SET minimum_reader=90000")
	if err := store.Ready(ctx, pool); err == nil {
		t.Fatal("incompatible reader reported ready")
	}
}
