package store

import (
	"context"
	"fmt"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/nyashahama/ductdelta-app/internal/domain"
)

type Retention struct{ pool *pgxpool.Pool }

func NewRetention(pool *pgxpool.Pool) *Retention { return &Retention{pool: pool} }
func (s *Retention) CleanupAuth(ctx context.Context) error {
	_, err := s.pool.Exec(ctx, "SELECT cleanup_expired_auth()")
	return err
}
func (s *Retention) AnonymizeUsers(ctx context.Context) error {
	_, err := s.pool.Exec(ctx, "SELECT anonymize_inactive_users()")
	return err
}
func (s *Retention) PurgeLogs(ctx context.Context) error {
	_, err := s.pool.Exec(ctx, "SELECT purge_llm_calls(now()-interval '13 months'),purge_audit_log(now()-interval '2 years'),prune_offboarding_receipts(),prune_source_archives()")
	return err
}

func (s *Retention) DueUploadTenants(ctx context.Context, reason string) ([]domain.TenantID, error) {
	rows, err := s.pool.Query(ctx, "SELECT id::text FROM due_upload_tenants($1) id", reason)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var ids []domain.TenantID
	for rows.Next() {
		var raw string
		if err := rows.Scan(&raw); err != nil {
			return nil, err
		}
		id, err := domain.ParseTenantID(raw)
		if err != nil {
			return nil, err
		}
		ids = append(ids, id)
	}
	return ids, rows.Err()
}
func (s *Retention) WithdrawUploads(ctx context.Context, tenant domain.TenantID, reason string, limit int) ([]string, error) {
	var keys []string
	err := WithTenantTx(ctx, s.pool, tenant.String(), func(tx pgx.Tx) error {
		rows, err := tx.Query(ctx, `WITH due AS (
    SELECT key FROM uploads WHERE purge_reason=$1 OR (purged_at IS NULL AND
    (($1='unreferenced' AND referenced_at IS NULL AND created_at < now()-interval '24 hours')
    OR ($1='audio' AND kind='audio' AND created_at < now()-interval '90 days')))
    ORDER BY created_at,key LIMIT $2 FOR UPDATE SKIP LOCKED)
    UPDATE uploads u SET purged_at=coalesce(u.purged_at,now()),purge_reason=$1
    FROM due WHERE u.key=due.key RETURNING u.key`, reason, limit)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var key string
			if err := rows.Scan(&key); err != nil {
				return err
			}
			keys = append(keys, key)
		}
		return rows.Err()
	})
	return keys, err
}
func (s *Retention) ConfirmDeletion(ctx context.Context, tenant domain.TenantID, key, reason string) error {
	return WithTenantTx(ctx, s.pool, tenant.String(), func(tx pgx.Tx) error {
		switch reason {
		case "unreferenced":
			_, err := tx.Exec(ctx, "DELETE FROM uploads WHERE key=$1 AND purge_reason='unreferenced'", key)
			return err
		case "audio":
			_, err := tx.Exec(ctx, `WITH confirmed AS (UPDATE uploads SET purge_reason=NULL WHERE key=$1 AND purge_reason='audio' RETURNING tenant_id,key)
    INSERT INTO audit_log(tenant_id,action,subject_type,detail)
    SELECT tenant_id,'audio_purged','upload',jsonb_build_object('key',key) FROM confirmed`, key)
			return err
		}
		return fmt.Errorf("invalid purge reason %q", reason)
	})
}
