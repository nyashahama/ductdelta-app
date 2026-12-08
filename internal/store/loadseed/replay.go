package loadseed

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"

	"github.com/jackc/pgx/v5"
)

// PrepareReplay keeps the indexed corpus and gives each watcher an unused first
// card. Previous session events remain available in the disposable database.
func PrepareReplay(ctx context.Context, dsn, dir string) error {
	if err := CheckDSN(dsn, dir, "ductdelta_owner"); err != nil {
		return err
	}
	conn, err := pgx.Connect(ctx, dsn)
	if err != nil {
		return err
	}
	defer func() { _ = conn.Close(context.Background()) }()
	if err := VerifySocket(ctx, conn, dir); err != nil {
		return err
	}
	return prepareReplay(ctx, conn, filepath.Join(dir, "fixture.json"))
}

func prepareReplay(ctx context.Context, conn *pgx.Conn, path string) error {
	data, err := os.ReadFile(path)
	if err != nil {
		return err
	}
	var fixture Fixture
	if err := json.Unmarshal(data, &fixture); err != nil {
		return err
	}
	err = pgx.BeginFunc(ctx, conn, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, "SELECT pg_advisory_xact_lock(hashtextextended('ductdelta_load_watchers',0))"); err != nil {
			return err
		}
		for tenantIndex, tenant := range fixture.Tenants {
			for i, account := range tenant.Accounts {
				id, err := prepareAccount(ctx, tx, tenant.ID, technicianEmail(tenantIndex, i), account)
				if err != nil {
					return fmt.Errorf("prepare account %d in tenant %s: %w", i, tenant.ID, err)
				}
				tenant.Accounts[i].SessionID = id
			}
		}
		return nil
	})
	if err != nil {
		return err
	}
	// If publication is interrupted, the previous manifest remains valid.
	// The next run can select the unused sessions committed above.
	tmp, err := os.CreateTemp(filepath.Dir(path), ".fixture-*.tmp")
	if err != nil {
		return err
	}
	defer func() { _ = os.Remove(tmp.Name()) }()
	if err := json.NewEncoder(tmp).Encode(fixture); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	return os.Rename(tmp.Name(), path)
}

func prepareAccount(ctx context.Context, tx pgx.Tx, tenant, email string, account Account) (string, error) {
	digest := sha256.Sum256([]byte(account.Token))
	var user string
	err := tx.QueryRow(ctx, `UPDATE auth_sessions a SET last_seen_at=now(),
		expires_at=now()+interval '4 hours', absolute_expires_at=now()+interval '8 hours'
		FROM users u WHERE (u.tenant_id,u.id)=(a.tenant_id,a.user_id) AND u.active AND u.email=$2
		AND a.tenant_id=$1 AND a.token_hash=$3 AND a.kind='bearer' AND a.revoked_at IS NULL
		RETURNING a.user_id::text`, tenant, email, digest[:]).Scan(&user)
	if err != nil || account.SessionID == "" {
		return "", err
	}
	var ready *string
	err = tx.QueryRow(ctx, `SELECT (
		SELECT s.id::text FROM sessions s JOIN jobs j ON (j.tenant_id,j.id)=(s.tenant_id,s.job_id)
		WHERE s.tenant_id=source.tenant_id AND s.started_by=source.started_by AND j.asset_id=original.asset_id
		  AND s.status='active' AND s.next_seq=3 AND s.pending_step_for_seq IS NULL
		ORDER BY s.id LIMIT 1
	) FROM sessions source JOIN jobs original ON (original.tenant_id,original.id)=(source.tenant_id,source.job_id)
	WHERE source.tenant_id=$1 AND source.id=$2 AND original.asset_id=$3 AND source.started_by=$4`,
		tenant, account.SessionID, account.AssetID, user).Scan(&ready)
	if err != nil {
		return "", err
	}
	if ready != nil {
		return *ready, nil
	}
	return seedSession(ctx, tx, tenant, account.AssetID, user)
}
