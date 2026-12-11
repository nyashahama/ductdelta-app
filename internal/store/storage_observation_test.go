package store_test

import (
	"testing"
	"time"

	"github.com/nyashahama/ductdelta-app/internal/store"
	"github.com/nyashahama/ductdelta-app/internal/testkit"
)

// The runtime can report the last storage reading and its age, so a stale
// provider signal is visible before it matters.
func TestStorageObservationReportsReadingAndAge(t *testing.T) {
	ctx := t.Context()
	pg := testkit.StartPostgres(t)
	if err := store.MigrateUp(ctx, pg.OwnerDSN); err != nil {
		t.Fatal(err)
	}
	pool, err := store.OpenPool(ctx, pg.AppDSN, 0, 2)
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	if _, ok, err := store.StorageObservation(ctx, pool); err != nil || ok {
		t.Fatalf("observation before any reading: ok = %t, err = %v", ok, err)
	}
	if err := store.RecordStorageUsage(ctx, pg.OwnerDSN, "91.5", time.Now().Add(-time.Hour)); err != nil {
		t.Fatal(err)
	}
	got, ok, err := store.StorageObservation(ctx, pool)
	if err != nil || !ok || got.UsedPercent != 91.5 || got.Age < 59*time.Minute || got.Age > 61*time.Minute {
		t.Fatalf("observation = %+v, ok = %t, err = %v", got, ok, err)
	}
}
