package store_test

import (
	"context"
	"errors"
	"testing"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/nyashahama/ductdelta-app/internal/store"
	"github.com/nyashahama/ductdelta-app/internal/testkit"
)

func TestDatabaseReadiness(t *testing.T) {
	cluster := testkit.StartPostgres(t)
	ctx := t.Context()
	if pool, err := store.OpenPool(ctx, cluster.OwnerDSN, 0, 2); err == nil {
		pool.Close()
		t.Fatal("runtime accepted owner credentials")
	}
	if err := store.MigrateUp(ctx, cluster.AppDSN); err == nil {
		t.Fatal("migrator accepted runtime credentials")
	}
	before, err := store.MigrationStatus(ctx, cluster.OwnerDSN)
	if err != nil || len(before) == 0 {
		t.Fatalf("pending migration status = %v, %v", before, err)
	}
	for _, migration := range before {
		if migration.Applied {
			t.Fatalf("version %d applied before migration", migration.Version)
		}
	}

	pool, err := store.OpenPool(ctx, cluster.AppDSN, 0, 2)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	if err := store.Ready(ctx, pool); err == nil {
		t.Fatal("empty database is ready")
	}
	migrations := make(chan error, 2)
	for range cap(migrations) {
		go func() { migrations <- store.MigrateUp(ctx, cluster.OwnerDSN) }()
	}
	for range cap(migrations) {
		if err := <-migrations; err != nil {
			t.Error(err)
		}
	}
	if t.Failed() {
		t.Fatal("concurrent migrations did not reach head")
	}
	after, err := store.MigrationStatus(ctx, cluster.OwnerDSN)
	if err != nil || len(after) != len(before) {
		t.Fatalf("applied migration status = %v, %v", after, err)
	}
	for _, migration := range after {
		if !migration.Applied {
			t.Fatalf("version %d still pending", migration.Version)
		}
	}
	if err := store.Ready(ctx, pool); err != nil {
		t.Fatal(err)
	}

	var socketOnly bool
	if err := pool.QueryRow(ctx, `
		SELECT pg_catalog.inet_server_addr() IS NULL
		   AND pg_catalog.current_setting('listen_addresses') = ''`).Scan(&socketOnly); err != nil || !socketOnly {
		t.Fatalf("database socket-only = %v, %v", socketOnly, err)
	}
	for _, table := range []string{"public.goose_db_version", "river.river_migration"} {
		var canWrite bool
		if err := pool.QueryRow(ctx, "SELECT pg_catalog.has_table_privilege($1, 'INSERT, UPDATE, DELETE')", table).Scan(&canWrite); err != nil || canWrite {
			t.Fatalf("runtime can change %s = %v, %v", table, canWrite, err)
		}
	}

	admin := connectOwner(t, ctx, cluster.BootstrapDSN)
	for _, tc := range []struct {
		name    string
		change  string
		restore string
	}{
		{"missing application version", "DELETE FROM public.goose_db_version WHERE version_id = 1",
			"INSERT INTO public.goose_db_version (version_id, is_applied) VALUES (1, true)"},
		{"unknown application version", "INSERT INTO public.goose_db_version (version_id, is_applied) VALUES (99999, true)",
			"DELETE FROM public.goose_db_version WHERE version_id = 99999"},
		{"missing River version", "DELETE FROM river.river_migration WHERE line = 'main' AND version = 1",
			"INSERT INTO river.river_migration (line, version) VALUES ('main', 1)"},
		{"unknown River version", "INSERT INTO river.river_migration (line, version) VALUES ('main', 99999)",
			"DELETE FROM river.river_migration WHERE version = 99999"},
		{"runtime bypasses RLS", "ALTER ROLE ductdelta_app BYPASSRLS", "ALTER ROLE ductdelta_app NOBYPASSRLS"},
		{"runtime can assume owner", "GRANT ductdelta_owner TO ductdelta_app", "REVOKE ductdelta_owner FROM ductdelta_app"},
		{"runtime owns a tenant table", "ALTER TABLE public.sites OWNER TO ductdelta_app", "ALTER TABLE public.sites OWNER TO ductdelta_owner"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			runSQL(t, ctx, admin, tc.change)
			if err := store.Ready(ctx, pool); err == nil {
				t.Error("database reported ready with altered migration history or role")
			}
			runSQL(t, ctx, admin, tc.restore)
			if err := store.Ready(ctx, pool); err != nil {
				t.Fatalf("readiness did not recover: %v", err)
			}
		})
	}
}

func TestTenantTransaction(t *testing.T) {
	cluster := testkit.StartPostgres(t)
	ctx := t.Context()
	if err := store.MigrateUp(ctx, cluster.OwnerDSN); err != nil {
		t.Fatal(err)
	}
	pool, err := store.OpenPool(ctx, cluster.AppDSN, 0, 1)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	owner := connectOwner(t, ctx, cluster.OwnerDSN)
	const tenantA = "0190a000-0000-7000-8000-00000000000a"
	const tenantB = "0190a000-0000-7000-8000-00000000000b"
	runSQL(t, ctx, owner, "INSERT INTO tenants (id, name) VALUES ($1, 'A'), ($2, 'B')", tenantA, tenantB)
	runSQL(t, ctx, owner, "INSERT INTO sites (id, tenant_id, name) VALUES (uuidv7(), $1, 'A site'), (uuidv7(), $2, 'B site')", tenantA, tenantB)
	assertSiteCount(t, ctx, pool, 0)

	if err := store.WithTenantTx(ctx, pool, tenantA, func(tx pgx.Tx) error {
		assertSiteCount(t, ctx, tx, 1)
		var siteName string
		if err := tx.QueryRow(ctx, "SELECT name FROM sites").Scan(&siteName); err != nil || siteName != "A site" {
			t.Fatalf("site = %q, %v", siteName, err)
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	assertSiteCount(t, ctx, pool, 0)
	err = store.WithTenantTx(ctx, pool, tenantB, func(tx pgx.Tx) error {
		_, err := tx.Exec(ctx, "INSERT INTO sites (id, tenant_id, name) VALUES (uuidv7(), $1, 'Forbidden')", tenantA)
		return err
	})
	var pgErr *pgconn.PgError
	if !errors.As(err, &pgErr) || pgErr.Code != "42501" {
		t.Fatalf("cross-tenant insert error = %v, want insufficient_privilege", err)
	}
	assertSiteCount(t, ctx, pool, 0)
	if err := store.WithTenantTx(ctx, pool, "", func(pgx.Tx) error {
		t.Error("callback ran without a tenant")
		return nil
	}); err == nil {
		t.Fatal("accepted an empty tenant")
	}
}

func connectOwner(t *testing.T, ctx context.Context, dsn string) *pgx.Conn {
	t.Helper()
	conn, err := pgx.Connect(ctx, dsn)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = conn.Close(context.Background()) })
	return conn
}

type executor interface {
	Exec(context.Context, string, ...any) (pgconn.CommandTag, error)
}

func runSQL(t *testing.T, ctx context.Context, conn executor, query string, args ...any) {
	t.Helper()
	if _, err := conn.Exec(ctx, query, args...); err != nil {
		t.Fatal(err)
	}
}

type rowQuerier interface {
	QueryRow(context.Context, string, ...any) pgx.Row
}

func assertSiteCount(t *testing.T, ctx context.Context, conn rowQuerier, want int) {
	t.Helper()
	var got int
	if err := conn.QueryRow(ctx, "SELECT count(*) FROM sites").Scan(&got); err != nil || want != got {
		t.Fatalf("visible sites = %d, %v, want %d", got, err, want)
	}
}
