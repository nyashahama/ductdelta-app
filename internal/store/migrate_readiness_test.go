package store

import (
	"context"
	"fmt"
	"io/fs"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/stdlib"
	"github.com/nyashahama/ductdelta-app/internal/testkit"
	"github.com/pressly/goose/v3"
	"github.com/riverqueue/river/rivermigrate"
)

func TestEarlierReaderStaysReadyWhenNextMigrationFails(t *testing.T) {
	ctx, cancel := context.WithTimeout(t.Context(), 30*time.Second)
	defer cancel()
	const readerHead = 82
	cluster := testkit.StartPostgres(t)
	owner, err := openOwnerPool(ctx, cluster.OwnerDSN)
	if err != nil {
		t.Fatal(err)
	}
	defer owner.Close()
	files, err := fs.Sub(migrationFiles, "migrations")
	if err != nil {
		t.Fatal(err)
	}
	ownerDB := stdlib.OpenDBFromPool(owner)
	defer ownerDB.Close()
	current, err := goose.NewProvider(goose.DialectPostgres, ownerDB, files, goose.WithDisableGlobalRegistry(true))
	if err != nil {
		t.Fatal(err)
	}
	var newerVersions []int64
	for _, migration := range current.ListSources() {
		if migration.Version > readerHead {
			newerVersions = append(newerVersions, migration.Version)
		}
	}
	previous, err := goose.NewProvider(goose.DialectPostgres, ownerDB, files,
		goose.WithDisableGlobalRegistry(true), goose.WithExcludeVersions(newerVersions))
	if err != nil {
		t.Fatal(err)
	}
	// Bootstrap the historical release directly. Future migrations can be
	// irreversible and must never run during setup.
	if _, err := previous.Up(ctx); err != nil {
		t.Fatal(err)
	}
	river, err := riverMigrator(owner)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := river.Migrate(ctx, rivermigrate.DirectionUp, nil); err != nil {
		t.Fatal(err)
	}
	if err := pgx.BeginFunc(ctx, owner, func(tx pgx.Tx) error {
		return grantRuntimeMigrationAccess(ctx, tx)
	}); err != nil {
		t.Fatal(err)
	}
	exec := func(t *testing.T, conn interface {
		Exec(context.Context, string, ...any) (pgconn.CommandTag, error)
	}, query string) {
		t.Helper()
		if _, err := conn.Exec(ctx, query); err != nil {
			t.Fatal(err)
		}
	}
	exec(t, owner, "UPDATE schema_compatibility SET release_head=82")
	runtime, err := OpenPool(ctx, cluster.AppDSN, 0, 2)
	if err != nil {
		t.Fatal(err)
	}
	defer runtime.Close()
	previousReady := func() error {
		return pgx.BeginTxFunc(ctx, runtime, pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly}, func(tx pgx.Tx) error {
			if err := checkRuntimeRole(ctx, tx); err != nil {
				return err
			}
			status, err := applicationStatus(ctx, tx, previous, true)
			if err != nil {
				return err
			}
			for _, migration := range status {
				if !migration.Applied {
					return fmt.Errorf("migration %d is pending", migration.Version)
				}
			}
			return nil
		})
	}
	if err := previousReady(); err != nil {
		t.Fatalf("reader at 82 was not ready before migration: %v", err)
	}

	bootstrap, err := pgx.Connect(ctx, cluster.BootstrapDSN)
	if err != nil {
		t.Fatal(err)
	}
	defer bootstrap.Close(t.Context())
	// Pause the real migration 84 after it executes part of its SQL.
	exec(t, bootstrap, `CREATE FUNCTION test_block_migration_84() RETURNS event_trigger LANGUAGE plpgsql AS $$
	BEGIN
		IF EXISTS (SELECT FROM pg_event_trigger_ddl_commands()
			WHERE object_identity = 'public.invalidate_corrected_callback_source()') THEN
			PERFORM pg_advisory_xact_lock(840084);
			RAISE EXCEPTION 'synthetic migration 84 failure';
		END IF;
	END
	$$`)
	exec(t, bootstrap, "CREATE EVENT TRIGGER test_block_migration_84 ON ddl_command_end WHEN TAG IN ('CREATE FUNCTION') EXECUTE FUNCTION test_block_migration_84()")
	var head int64
	var state83, state84, objects84 bool
	readState := func(t *testing.T) {
		t.Helper()
		if err := owner.QueryRow(ctx, `SELECT release_head,
			EXISTS(SELECT FROM goose_db_version WHERE version_id=83 AND is_applied),
			EXISTS(SELECT FROM goose_db_version WHERE version_id=84 AND is_applied),
			to_regprocedure('public.invalidate_corrected_callback_source()') IS NOT NULL
			FROM schema_compatibility WHERE singleton`).Scan(&head, &state83, &state84, &objects84); err != nil {
			t.Fatal(err)
		}
	}
	for _, retry := range []string{"new upgrade", "retry with stale metadata"} {
		t.Run(retry, func(t *testing.T) {
			if retry == "retry with stale metadata" {
				// Model a deployment interrupted under the former migrator after
				// migration 83 committed and before it acknowledged compatibility.
				if _, err := owner.Exec(ctx, "UPDATE schema_compatibility SET release_head=82"); err != nil {
					t.Fatal(err)
				}
			}
			gate, err := pgx.Connect(ctx, cluster.BootstrapDSN)
			if err != nil {
				t.Fatal(err)
			}
			defer gate.Close(ctx)
			upgrade, cancelUpgrade := context.WithCancel(ctx)
			defer cancelUpgrade()
			exec(t, gate, "SELECT pg_advisory_lock(840084)")
			failed := make(chan error, 1)
			go func() { failed <- MigrateUp(upgrade, cluster.OwnerDSN) }()
			for {
				var blocked bool
				if err := owner.QueryRow(ctx, `SELECT EXISTS (SELECT FROM pg_stat_activity
			WHERE usename='ductdelta_owner' AND wait_event='advisory'
			AND query LIKE '%CREATE FUNCTION invalidate_corrected_callback_source%')`).Scan(&blocked); err != nil {
					t.Fatalf("wait for blocked migration: %v", err)
				}
				if blocked {
					break
				}
				select {
				case err := <-failed:
					t.Fatalf("migration exited before reaching the block: %v", err)
				case <-time.After(10 * time.Millisecond):
				case <-ctx.Done():
					t.Fatal("migration 84 did not reach its controlled lock")
				}
			}
			if err := previousReady(); err != nil {
				t.Errorf("reader at 82 lost readiness after 83 committed while 84 was blocked: %v", err)
			}
			exec(t, gate, "SELECT pg_advisory_unlock(840084)")
			if err := <-failed; err == nil || !strings.Contains(err.Error(), "synthetic migration 84 failure") {
				t.Fatalf("expected real migration 84 to fail: %v", err)
			}
			if err := previousReady(); err != nil {
				t.Errorf("reader at 82 lost readiness after migration 84 rolled back: %v", err)
			}
			readState(t)
			if head != 83 || !state83 || state84 || objects84 {
				t.Errorf("failed upgrade state is head %d, 83 applied %t, 84 applied %t, 84 function exists %t", head, state83, state84, objects84)
			}
		})
	}

	exec(t, bootstrap, "DROP EVENT TRIGGER test_block_migration_84")
	retried := make(chan error, 2)
	for range 2 {
		go func() { retried <- MigrateUp(ctx, cluster.OwnerDSN) }()
	}
	for range 2 {
		if err := <-retried; err != nil {
			t.Fatalf("concurrent upgrade retry: %v", err)
		}
	}
	readState(t)
	if want := schemaHead(current); head != want || !state83 || !state84 {
		t.Fatalf("retry state is head %d (want %d), 83 applied %t, 84 applied %t", head, want, state83, state84)
	}
	if err := Ready(ctx, runtime); err != nil {
		t.Fatalf("current binary not ready after retry: %v", err)
	}
	if err := pgx.BeginFunc(ctx, owner, func(tx pgx.Tx) error {
		_, err := applicationStatus(ctx, tx, previous, false)
		return err
	}); err == nil || !strings.Contains(err.Error(), "unexpected application migration version") {
		t.Fatalf("previous owner accepted newer application history: %v", err)
	}
	// The retry also runs any newer migrations embedded in this binary. Test
	// the old reader against the actual floor or raise it to exercise a contract.
	var floor int64
	if err := owner.QueryRow(ctx, "SELECT minimum_reader FROM schema_compatibility WHERE singleton").Scan(&floor); err != nil {
		t.Fatal(err)
	}
	if floor <= readerHead {
		if err := previousReady(); err != nil {
			t.Fatalf("reader at 82 not ready after a compatible release: %v", err)
		}
		exec(t, owner, "UPDATE schema_compatibility SET minimum_reader=release_head")
		floor = head
	}
	if err := previousReady(); err == nil || !strings.Contains(err.Error(), fmt.Sprintf("minimum supported reader %d", floor)) {
		t.Fatalf("old reader accepted newer minimum reader %d: %v", floor, err)
	}
	unknown := head + 1
	if _, err := owner.Exec(ctx, "INSERT INTO goose_db_version(version_id,is_applied) VALUES($1,true)", unknown); err != nil {
		t.Fatal(err)
	}
	problem := fmt.Sprintf("unexpected application migration version %d", unknown)
	if err := Ready(ctx, runtime); err == nil || !strings.Contains(err.Error(), problem) {
		t.Fatalf("reader accepted an unacknowledged out-of-band migration: %v", err)
	}
	if err := MigrateUp(ctx, cluster.OwnerDSN); err == nil || !strings.Contains(err.Error(), problem) {
		t.Fatalf("owner accepted an out-of-band migration: %v", err)
	}
}
