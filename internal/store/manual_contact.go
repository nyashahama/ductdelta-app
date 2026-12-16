package store

import (
	"context"
	"errors"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/nyashahama/ductdelta-app/internal/auth"
	"github.com/nyashahama/ductdelta-app/internal/domain"
)

func (f *Field) ManualContact(ctx context.Context, actor auth.Principal) (domain.ManualContact, error) {
	var c domain.ManualContact
	err := WithTenantTx(ctx, f.pool, actor.TenantID.String(), func(tx pgx.Tx) error {
		return readManualContact(ctx, tx, &c)
	})
	return c, err
}

// Keep the saved preference through temporary deactivation. The fallback must
// carry its version so an administrator can replace an unavailable owner.
func readManualContact(ctx context.Context, tx pgx.Tx, c *domain.ManualContact) error {
	var id pgtype.UUID
	err := tx.QueryRow(ctx, `SELECT u.id,u.name,u.role,coalesce(c.version,0),c.user_id IS DISTINCT FROM u.id
 FROM users u LEFT JOIN manual_contacts c ON c.tenant_id=u.tenant_id
 WHERE u.active AND u.role IN ('admin','lead')
 ORDER BY (c.user_id=u.id) DESC NULLS LAST,(u.role='admin') DESC,u.created_at,u.id LIMIT 1`).
		Scan(&id, &c.Name, &c.Role, &c.Version, &c.Automatic)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil
	}
	c.ID = domain.UserID(id.Bytes)
	return err
}

func (f *Field) SetManualContact(ctx context.Context, actor auth.Principal, user domain.UserID, version int, requestID string) error {
	return WithTenantTx(ctx, f.pool, actor.TenantID.String(), func(tx pgx.Tx) error {
		var allowed, available bool
		err := tx.QueryRow(ctx, `SELECT
 EXISTS(SELECT FROM users WHERE id=$1 AND active AND role='admin' FOR SHARE),
 EXISTS(SELECT FROM users WHERE id=$2 AND active AND role IN ('lead','admin') FOR SHARE)`,
			pgUUID(actor.UserID), pgUUID(user)).Scan(&allowed, &available)
		if err != nil {
			return err
		}
		if !allowed {
			return domain.ErrForbidden
		}
		if !available {
			return domain.ErrNotFound
		}

		var next int
		if version == 0 {
			err = tx.QueryRow(ctx, `INSERT INTO manual_contacts(tenant_id,user_id)
 VALUES(current_tenant(),$1) ON CONFLICT DO NOTHING RETURNING version`, pgUUID(user)).Scan(&next)
		} else {
			err = tx.QueryRow(ctx, `UPDATE manual_contacts SET user_id=$1,version=version+1
 WHERE tenant_id=current_tenant() AND version=$2 RETURNING version`, pgUUID(user), version).Scan(&next)
		}
		if errors.Is(err, pgx.ErrNoRows) {
			var replay bool
			if err := tx.QueryRow(ctx, `SELECT EXISTS(SELECT FROM manual_contacts
 WHERE user_id=$1 AND version-1=$2)`, pgUUID(user), version).Scan(&replay); err != nil {
				return err
			}
			if !replay {
				return domain.ErrVersionMismatch
			}
			return nil
		}
		if err != nil {
			return err
		}
		return recordIdentityAudit(ctx, tx, actor.TenantID, actor.UserID, "manual_contact.changed", "user", pgUUID(user), requestID, map[string]any{"version": next})
	})
}
