package store_test

import (
	"github.com/nyashahama/ductdelta-app/internal/store"
	"github.com/nyashahama/ductdelta-app/internal/testkit"
	"testing"
)

func TestOnlyOwnerCanFinalizeOffboarding(t *testing.T) {
	pg := testkit.StartPostgres(t)
	ctx := t.Context()
	if err := store.MigrateUp(ctx, pg.OwnerDSN); err != nil {
		t.Fatal(err)
	}
	owner := connectOwner(t, ctx, pg.OwnerDSN)
	var app, operator bool
	if err := owner.QueryRow(ctx, `SELECT has_function_privilege('ductdelta_app','public.delete_tenant(uuid)','EXECUTE'),has_function_privilege('ductdelta_owner','public.delete_tenant(uuid)','EXECUTE')`).Scan(&app, &operator); err != nil || app || !operator {
		t.Fatalf("offboarding permission runtime=%v owner=%v err=%v", app, operator, err)
	}
}
