package store

import (
	"context"
	"database/sql"
	"embed"
	"fmt"
	"io/fs"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jackc/pgx/v5/stdlib"
	"github.com/pressly/goose/v3"
	"github.com/pressly/goose/v3/database"
	"github.com/riverqueue/river/riverdriver/riverpgxv5"
	"github.com/riverqueue/river/rivermigrate"
)

// RiverSchema is the separate schema used by all River clients.
const RiverSchema = "river"

// This migration creates schema_compatibility for the first time.
const schemaCompatibilityVersion = 43

//go:embed migrations/*.sql
var migrationFiles embed.FS

// Migration is one known release migration and its database state.
type Migration struct {
	Source  string
	Version int64
	Applied bool
}

// MigrateUp applies application and River migrations under the owner role.
func MigrateUp(ctx context.Context, ownerDSN string) error {
	pool, err := openOwnerPool(ctx, ownerDSN)
	if err != nil {
		return err
	}
	defer pool.Close()
	provider, cleanup, err := migrationProvider(pool)
	if err != nil {
		return err
	}
	defer cleanup()
	river, err := riverMigrator(pool)
	if err != nil {
		return err
	}
	// Hold the lock across both migration systems and the final grants.
	return pgx.BeginFunc(ctx, pool, func(lock pgx.Tx) error {
		if _, err := lock.Exec(ctx, "SELECT pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('ductdelta:migrations', 0))"); err != nil {
			return fmt.Errorf("lock database migrations: %w", err)
		}
		status, err := applicationStatus(ctx, lock, provider, false)
		if err != nil {
			return err
		}
		if _, err := river.ExistingVersionsTx(ctx, lock); err != nil {
			return fmt.Errorf("read River migration history: %w", err)
		}
		// Repair a stale head left by a pre-existing release that committed Goose
		// versions before recording compatibility. Keep this commit separate from
		// the advisory-lock transaction so it cannot block later Goose writes.
		if err := acknowledgeCommittedSchema(ctx, pool, status); err != nil {
			return err
		}
		if _, err := provider.Up(ctx); err != nil {
			return fmt.Errorf("apply application migrations: %w", err)
		}
		if _, err := river.Migrate(ctx, rivermigrate.DirectionUp, nil); err != nil {
			return fmt.Errorf("apply River migrations: %w", err)
		}
		return grantRuntimeMigrationAccess(ctx, lock)
	})
}

func acknowledgeCommittedSchema(ctx context.Context, pool *pgxpool.Pool, status []Migration) error {
	var installed bool
	var head int64
	for _, migration := range status {
		if migration.Applied {
			installed = installed || migration.Version == schemaCompatibilityVersion
			head = max(head, migration.Version)
		}
	}
	if installed {
		if _, err := pool.Exec(ctx, `UPDATE public.schema_compatibility SET release_head=$1
            WHERE singleton AND release_head<$1`, head); err != nil {
			return fmt.Errorf("acknowledge committed application migrations: %w", err)
		}
	}
	return nil
}

// MigrationStatus lists application and River migrations without modifying the database.
func MigrationStatus(ctx context.Context, ownerDSN string) ([]Migration, error) {
	pool, err := openOwnerPool(ctx, ownerDSN)
	if err != nil {
		return nil, err
	}
	defer pool.Close()
	return databaseStatus(ctx, pool, false)
}

// Ready checks the live runtime role and both complete migration histories.
func Ready(ctx context.Context, pool *pgxpool.Pool) error {
	status, err := databaseStatus(ctx, pool, true)
	if err != nil {
		return err
	}
	for _, migration := range status {
		if !migration.Applied {
			return fmt.Errorf("%s migration %d is pending", migration.Source, migration.Version)
		}
	}
	return nil
}

func databaseStatus(ctx context.Context, pool *pgxpool.Pool, runtime bool) ([]Migration, error) {
	provider, cleanup, err := migrationProvider(pool)
	if err != nil {
		return nil, err
	}
	defer cleanup()
	river, err := riverMigrator(pool)
	if err != nil {
		return nil, err
	}
	var result []Migration
	err = pgx.BeginTxFunc(ctx, pool, pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly}, func(tx pgx.Tx) error {
		if runtime {
			if err := checkRuntimeRole(ctx, tx); err != nil {
				return err
			}
		}
		status, err := applicationStatus(ctx, tx, provider, runtime)
		if err != nil {
			return err
		}
		existing, err := river.ExistingVersionsTx(ctx, tx)
		if err != nil {
			return fmt.Errorf("read River migration history: %w", err)
		}
		applied := make(map[int]bool, len(existing))
		for _, migration := range existing {
			applied[migration.Version] = true
		}
		for _, migration := range river.AllVersions() {
			status = append(status, Migration{Source: "river", Version: int64(migration.Version), Applied: applied[migration.Version]})
		}
		result = status
		return nil
	})
	return result, err
}

func schemaHead(provider *goose.Provider) int64 {
	var head int64
	for _, m := range provider.ListSources() {
		head = max(head, m.Version)
	}
	return head
}
func applicationStatus(ctx context.Context, tx pgx.Tx, provider *goose.Provider, reader bool) ([]Migration, error) {
	var exists bool
	if err := tx.QueryRow(ctx, "SELECT pg_catalog.to_regclass('public.goose_db_version') IS NOT NULL").Scan(&exists); err != nil {
		return nil, fmt.Errorf("locate application migration history: %w", err)
	}
	applied := make(map[int64]bool)
	if exists {
		rows, err := tx.Query(ctx, `
			SELECT DISTINCT ON (version_id) version_id, is_applied
			FROM public.goose_db_version WHERE version_id <> 0
			ORDER BY version_id, id DESC`)
		if err != nil {
			return nil, fmt.Errorf("read application migration history: %w", err)
		}
		for rows.Next() {
			var version int64
			var isApplied bool
			if err := rows.Scan(&version, &isApplied); err != nil {
				rows.Close()
				return nil, err
			}
			applied[version] = isApplied
		}
		if err := rows.Err(); err != nil {
			return nil, err
		}
	}

	var status []Migration
	for _, migration := range provider.ListSources() {
		status = append(status, Migration{Source: "app", Version: migration.Version, Applied: applied[migration.Version]})
		delete(applied, migration.Version)
	}
	var newest int64
	head := schemaHead(provider)
	if reader && len(applied) > 0 {
		var floor int64
		if err := tx.QueryRow(ctx, "SELECT release_head, minimum_reader FROM schema_compatibility WHERE singleton").Scan(&newest, &floor); err != nil {
			return nil, err
		}
		if head < floor {
			return nil, fmt.Errorf("binary migration head %d predates minimum supported reader %d", head, floor)
		}
	}
	for version, isApplied := range applied {
		if reader && version > head && version <= newest {
			continue
		}
		if isApplied {
			return nil, fmt.Errorf("unexpected application migration version %d", version)
		}
	}
	return status, nil
}

func grantRuntimeMigrationAccess(ctx context.Context, tx pgx.Tx) error {
	statements := []string{
		"GRANT SELECT ON public.goose_db_version, river.river_migration TO ductdelta_app",
		"GRANT SELECT, INSERT, UPDATE, DELETE ON river.river_job, river.river_queue, river.river_leader, river.river_notification TO ductdelta_app",
		"GRANT USAGE ON ALL SEQUENCES IN SCHEMA river TO ductdelta_app",
	}
	for _, statement := range statements {
		if _, err := tx.Exec(ctx, statement); err != nil {
			return fmt.Errorf("grant runtime migration and queue access: %w", err)
		}
	}
	return nil
}

func openOwnerPool(ctx context.Context, dsn string) (*pgxpool.Pool, error) {
	config, err := pgxpool.ParseConfig(dsn)
	if err != nil {
		return nil, fmt.Errorf("invalid owner database connection settings")
	}
	config.MaxConns, config.MinConns, config.MinIdleConns = 4, 0, 0
	config.AfterConnect = func(ctx context.Context, conn *pgx.Conn) error {
		var allowed bool
		err := conn.QueryRow(ctx, `
			SELECT current_user = 'ductdelta_owner' AND session_user = current_user
			   AND pg_catalog.has_schema_privilege(current_user, 'public', 'CREATE')
			   AND pg_catalog.current_setting('server_version_num')::integer / 10000 = 18`).Scan(&allowed)
		if err != nil {
			return err
		}
		if !allowed {
			return fmt.Errorf("migrations require PostgreSQL 18 as ductdelta_owner")
		}
		return nil
	}
	// Goose's history table resides in public independently of DSN defaults.
	config.ConnConfig.RuntimeParams["search_path"] = "public,pg_temp"
	return pgxpool.NewWithConfig(ctx, config)
}

func migrationProvider(pool *pgxpool.Pool) (*goose.Provider, func(), error) {
	files, err := fs.Sub(migrationFiles, "migrations")
	if err != nil {
		return nil, nil, err
	}
	sqlDB := stdlib.OpenDBFromPool(pool)
	cleanup := func() { _ = sqlDB.Close() }
	versions, err := database.NewStore(database.DialectPostgres, goose.DefaultTablename)
	if err != nil {
		cleanup()
		return nil, nil, err
	}
	provider, err := goose.NewProvider(goose.DialectCustom, sqlDB, files,
		goose.WithStore(compatibilityVersions{versions}), goose.WithDisableGlobalRegistry(true), goose.WithAllowOutofOrder(true))
	if err != nil {
		cleanup()
		return nil, nil, fmt.Errorf("load application migrations: %w", err)
	}
	return provider, cleanup, nil
}

// Goose inserts the history row in the same transaction as a SQL migration.
type compatibilityVersions struct{ database.Store }

func (s compatibilityVersions) Insert(ctx context.Context, db database.DBTxConn, req database.InsertRequest) error {
	if req.Version < schemaCompatibilityVersion {
		return s.Store.Insert(ctx, db, req)
	}
	tx, ok := db.(*sql.Tx)
	if !ok {
		return fmt.Errorf("application migration %d must run in a transaction", req.Version)
	}
	if err := s.Store.Insert(ctx, tx, req); err != nil {
		return err
	}
	// Keep the greatest head for backfilled migrations and preserve the reader
	// floor set by any contract SQL in this same transaction.
	var recorded int64
	if err := tx.QueryRowContext(ctx, `UPDATE public.schema_compatibility
        SET release_head=GREATEST(release_head,$1) WHERE singleton RETURNING release_head`,
		req.Version).Scan(&recorded); err != nil {
		return fmt.Errorf("record application migration %d compatibility: %w", req.Version, err)
	}
	return nil
}

func riverMigrator(pool *pgxpool.Pool) (*rivermigrate.Migrator[pgx.Tx], error) {
	return rivermigrate.New(riverpgxv5.New(pool), &rivermigrate.Config{Schema: RiverSchema})
}
