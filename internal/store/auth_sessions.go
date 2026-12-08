package store

import (
	"context"
	"errors"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/nyashahama/ductdelta-app/internal/auth"
	"github.com/nyashahama/ductdelta-app/internal/domain"
)

func (i *Identity) ResolveSession(ctx context.Context, tokenHash [32]byte, kind auth.SessionKind) (auth.Session, error) {
	var session auth.Session
	err := pgx.BeginFunc(ctx, i.pool, func(tx pgx.Tx) error {
		var sessionID, tenantID, userID string
		err := tx.QueryRow(ctx, `SELECT session_id::text, tenant_id::text, user_id::text
			FROM resolve_auth_session($1) WHERE kind = $2`, tokenHash[:], kind).
			Scan(&sessionID, &tenantID, &userID)
		if err != nil {
			return err
		}
		if err := SetTenant(ctx, tx, tenantID); err != nil {
			return err
		}
		session.Profile, err = scanProfile(tx.QueryRow(ctx, `SELECT `+identityProfileColumns+`
			FROM auth_sessions s JOIN users u ON u.tenant_id = s.tenant_id AND u.id = s.user_id
			JOIN tenants t ON t.id = u.tenant_id
			WHERE s.id = $1 AND u.id = $2 AND u.active AND t.status = 'active'
				AND s.revoked_at IS NULL AND s.expires_at > clock_timestamp() AND s.absolute_expires_at > clock_timestamp()`, sessionID, userID))
		if err != nil {
			return err
		}
		id, err := domain.ParseAuthSessionID(sessionID)
		if err != nil {
			return err
		}
		session.Principal = auth.Principal{
			SessionID: id, UserID: session.User.ID, TenantID: session.Tenant.ID, Kind: kind, Role: session.User.Role,
		}
		return refreshAuthSession(ctx, tx, sessionID, &session.ExpiresAt)
	})
	if errors.Is(err, pgx.ErrNoRows) {
		return auth.Session{}, domain.ErrUnauthenticated
	}
	session.ExpiresAt = session.ExpiresAt.UTC()
	return session, err
}

func refreshAuthSession(ctx context.Context, tx pgx.Tx, id string, expires *time.Time) error {
	// The UPDATE only locks and writes a row when its interval has elapsed.
	// The guarded update rechecks that interval after concurrent callers commit.
	return tx.QueryRow(ctx, `WITH touched AS (
		UPDATE auth_sessions
		SET last_seen_at = now(),
			expires_at = least(absolute_expires_at,
				now() + CASE WHEN kind = 'cookie' THEN interval '12 hours' ELSE interval '30 days' END)
		WHERE id = $1 AND revoked_at IS NULL AND expires_at > clock_timestamp()
			AND last_seen_at <= now() - CASE WHEN kind = 'cookie' THEN interval '15 minutes' ELSE interval '1 hour' END
		RETURNING expires_at)
		SELECT expires_at FROM touched
		UNION ALL
		SELECT expires_at FROM auth_sessions WHERE id = $1 AND revoked_at IS NULL
			AND expires_at > clock_timestamp() AND NOT EXISTS (SELECT FROM touched)`, id).Scan(expires)
}

func (i *Identity) ListDevices(ctx context.Context, principal auth.Principal) ([]auth.Device, error) {
	items := []auth.Device{}
	err := WithTenantTx(ctx, i.pool, principal.TenantID.String(), func(tx pgx.Tx) error {
		rows, err := tx.Query(ctx, `SELECT id::text, kind, user_agent, created_at, last_seen_at
			FROM auth_sessions WHERE user_id = $1 AND revoked_at IS NULL AND expires_at > now()
			ORDER BY id DESC`, principal.UserID.String())
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var item auth.Device
			var id string
			if err := rows.Scan(&id, &item.Kind, &item.UserAgent, &item.CreatedAt, &item.LastSeenAt); err != nil {
				return err
			}
			item.ID, err = domain.ParseAuthSessionID(id)
			if err != nil {
				return err
			}
			item.CreatedAt = item.CreatedAt.UTC()
			item.LastSeenAt = item.LastSeenAt.UTC()
			item.Current = item.ID == principal.SessionID
			items = append(items, item)
		}
		return rows.Err()
	})
	return items, err
}

func (i *Identity) RevokeDevice(ctx context.Context, principal auth.Principal, id domain.AuthSessionID, requestID string) error {
	return WithTenantTx(ctx, i.pool, principal.TenantID.String(), func(tx pgx.Tx) error {
		command, err := tx.Exec(ctx, `UPDATE auth_sessions SET revoked_at = now()
			WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL AND expires_at > now()`, id.String(), principal.UserID.String())
		if err != nil {
			return err
		}
		if command.RowsAffected() == 0 {
			return domain.ErrNotFound
		}
		return recordIdentityAudit(ctx, tx, principal.TenantID, principal.UserID,
			"sign_out", "auth_session", id.String(), requestID, nil)
	})
}
