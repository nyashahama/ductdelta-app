package store

import (
	"context"
	"fmt"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/nyashahama/ductdelta-app/internal/store/db"
)

// OpenPool opens a PostgreSQL 18 pool under the restricted runtime role.
func OpenPool(ctx context.Context, dsn string, minConns, maxConns int32) (*pgxpool.Pool, error) {
	if minConns < 0 || maxConns < 1 || minConns > maxConns {
		return nil, fmt.Errorf("invalid database pool limits")
	}
	config, err := pgxpool.ParseConfig(dsn)
	if err != nil {
		return nil, fmt.Errorf("invalid runtime database connection settings")
	}
	config.MinConns = minConns
	config.MaxConns = maxConns
	config.AfterConnect = func(ctx context.Context, conn *pgx.Conn) error {
		return checkRuntimeRole(ctx, conn)
	}
	pool, err := pgxpool.NewWithConfig(ctx, config)
	if err != nil {
		return nil, err
	}
	if err := pool.Ping(ctx); err != nil {
		pool.Close()
		return nil, fmt.Errorf("open runtime database: %w", err)
	}
	return pool, nil
}

// SetTenant applies the tenant scope for the remainder of the transaction.
func SetTenant(ctx context.Context, tx pgx.Tx, tenantID string) error {
	id, err := uuid.Parse(tenantID)
	if err != nil || id == uuid.Nil {
		return fmt.Errorf("invalid tenant ID")
	}
	if err := db.New(tx).SetTenant(ctx, id.String()); err != nil {
		return fmt.Errorf("set tenant context: %w", err)
	}
	return nil
}

// WithTenantTx runs fn with a transaction-scoped tenant and commits on success.
func WithTenantTx(ctx context.Context, pool *pgxpool.Pool, tenantID string, fn func(pgx.Tx) error) error {
	return withTenantOptions(ctx, pool, tenantID, pgx.TxOptions{}, fn)
}

// A job, its current session and its history must describe one committed
// state even if another phone changes the visit between queries.
func withTenantSnapshot(ctx context.Context, pool *pgxpool.Pool, tenantID string, fn func(pgx.Tx) error) error {
	options := pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly}
	return withTenantOptions(ctx, pool, tenantID, options, fn)
}

func withTenantOptions(ctx context.Context, pool *pgxpool.Pool, tenantID string, options pgx.TxOptions, fn func(pgx.Tx) error) error {
	if scope, ok := ctx.Value(syncBatchKey{}).(syncBatch); ok {
		if pool != scope.pool || tenantID != scope.tenant {
			return fmt.Errorf("sync mutation uses a different database pool or tenant")
		}
		return pgx.BeginFunc(ctx, scope.tx, fn)
	}
	return pgx.BeginTxFunc(ctx, pool, options, func(tx pgx.Tx) error {
		if err := SetTenant(ctx, tx, tenantID); err != nil {
			return err
		}
		return fn(tx)
	})
}

type queryRower interface {
	QueryRow(context.Context, string, ...any) pgx.Row
}

func checkRuntimeRole(ctx context.Context, conn queryRower) error {
	var allowed bool
	err := conn.QueryRow(ctx, `
		SELECT EXISTS (
			SELECT 1 FROM pg_catalog.pg_roles AS app
			WHERE app.rolname = current_user
			  AND current_user = 'ductdelta_app'
			  AND session_user = current_user
			  AND NOT (app.rolsuper OR app.rolbypassrls OR app.rolcreatedb
			           OR app.rolcreaterole OR app.rolreplication)
			  AND NOT pg_catalog.pg_has_role(current_user, 'ductdelta_owner', 'MEMBER')
			  AND NOT pg_catalog.pg_has_role(current_user, 'pg_database_owner', 'MEMBER')
			  AND NOT EXISTS (
			      SELECT 1 FROM pg_catalog.pg_namespace AS ns
			      WHERE ns.nspname IN ('public', 'river')
			        AND pg_catalog.has_schema_privilege(current_user, ns.oid, 'CREATE')
			  )
			  AND NOT EXISTS (
			      SELECT 1 FROM pg_catalog.pg_class AS relation
			      JOIN pg_catalog.pg_namespace AS ns ON ns.oid = relation.relnamespace
			      WHERE ns.nspname IN ('public', 'river')
			        AND pg_catalog.pg_has_role(app.oid, relation.relowner, 'MEMBER')
			  )
		)
		AND pg_catalog.current_setting('server_version_num')::integer / 10000 = 18`).Scan(&allowed)
	if err != nil {
		return fmt.Errorf("verify database runtime role: %w", err)
	}
	if !allowed {
		return fmt.Errorf("runtime requires PostgreSQL 18 as the restricted ductdelta_app role")
	}
	return nil
}
