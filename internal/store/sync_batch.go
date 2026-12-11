package store

import (
	"context"
	"errors"
	"strconv"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/nyashahama/ductdelta-app/internal/domain"
)

type syncBatchKey struct{}

type syncBatch struct {
	pool   *pgxpool.Pool
	tx     pgx.Tx
	tenant string
}

// SyncBatch keeps a group of diagnostic writes and their leases invisible until
// they can commit together. PostgreSQL also limits the lock lifetime if a
// dependency stalls or the client disappears.
func (s *Sessions) SyncBatch(ctx context.Context, tenant domain.TenantID, apply func(context.Context) error) error {
	err := WithTenantTx(ctx, s.pool, tenant.String(), func(tx pgx.Tx) error {
		deadline, _ := ctx.Deadline()
		remaining := time.Until(deadline)
		if remaining <= 0 {
			return context.DeadlineExceeded
		}
		// Let the request deadline classify ordinary timeout errors. The server
		// watchdog also limits lock time if the client cannot cancel the query.
		watchdog := (remaining + 100*time.Millisecond).Milliseconds()
		if _, err := tx.Exec(ctx, "SELECT set_config('transaction_timeout',$1,true)", strconv.FormatInt(watchdog, 10)+"ms"); err != nil {
			return err
		}
		scope := syncBatch{pool: s.pool, tx: tx, tenant: tenant.String()}
		return apply(context.WithValue(ctx, syncBatchKey{}, scope))
	})
	if err != nil && ctx.Err() != nil {
		return ctx.Err()
	}
	if problem, ok := errors.AsType[*pgconn.PgError](err); ok && problem.Code == "25P04" {
		return context.DeadlineExceeded
	}
	return err
}

// SyncItem isolates unsuccessful HTTP items from the rest of a grouped batch.
func SyncItem(ctx context.Context, apply func(context.Context) error) error {
	scope, ok := ctx.Value(syncBatchKey{}).(syncBatch)
	if !ok {
		return apply(ctx)
	}
	return pgx.BeginFunc(ctx, scope.tx, func(tx pgx.Tx) error {
		scope.tx = tx
		return apply(context.WithValue(ctx, syncBatchKey{}, scope))
	})
}
