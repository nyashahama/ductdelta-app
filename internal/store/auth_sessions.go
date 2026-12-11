package store

import (
	"context"
	"errors"

	"github.com/jackc/pgx/v5"
	"github.com/nyashahama/ductdelta-app/internal/auth"
	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/store/db"
)

func (i *Identity) ResolveSession(ctx context.Context, tokenHash [32]byte, kind auth.SessionKind) (auth.Session, error) {
	var session auth.Session
	err := pgx.BeginFunc(ctx, i.pool, func(tx pgx.Tx) error {
		q := db.New(tx)
		resolved, err := q.ResolveSessionIdentity(ctx, tokenHash[:])
		if err != nil {
			return err
		}
		if auth.SessionKind(resolved.Kind) != kind {
			return domain.ErrUnauthenticated
		}
		if err := SetTenant(ctx, tx, resolved.TenantID.String()); err != nil {
			return err
		}
		profile, err := q.GetSessionProfile(ctx, db.GetSessionProfileParams{
			SessionID: resolved.SessionID, UserID: resolved.UserID,
		})
		if err != nil {
			return err
		}
		session.Profile = authProfile(db.LockSignInProfileRow(profile))
		session.Principal = auth.Principal{
			SessionID: domain.AuthSessionID(resolved.SessionID.Bytes), UserID: session.User.ID,
			TenantID: session.Tenant.ID, Kind: kind, Role: session.User.Role,
		}
		// The guarded update rechecks its interval after concurrent writers.
		expires, err := q.RefreshAuthSession(ctx, resolved.SessionID)
		session.ExpiresAt = expires.Time.UTC()
		return err
	})
	if errors.Is(err, pgx.ErrNoRows) {
		return auth.Session{}, domain.ErrUnauthenticated
	}
	return session, err
}

func (i *Identity) CheckStreamSession(ctx context.Context, p auth.Principal) error {
	return WithTenantTx(ctx, i.pool, p.TenantID.String(), func(tx pgx.Tx) error {
		current, err := db.New(tx).GetSessionProfile(ctx, db.GetSessionProfileParams{SessionID: pgUUID(p.SessionID), UserID: pgUUID(p.UserID)})
		if errors.Is(err, pgx.ErrNoRows) || err == nil && auth.Role(current.Role) != p.Role {
			return domain.ErrUnauthenticated
		}
		return err
	})
}

func (i *Identity) ListDevices(ctx context.Context, principal auth.Principal) ([]auth.Device, error) {
	items := []auth.Device{}
	err := WithTenantTx(ctx, i.pool, principal.TenantID.String(), func(tx pgx.Tx) error {
		rows, err := db.New(tx).ListAuthDevices(ctx, pgUUID(principal.UserID))
		if err != nil {
			return err
		}
		for _, row := range rows {
			id := domain.AuthSessionID(row.ID.Bytes)
			item := auth.Device{
				ID: id, Kind: auth.SessionKind(row.Kind), Current: id == principal.SessionID,
				CreatedAt: row.CreatedAt.Time.UTC(), LastSeenAt: row.LastSeenAt.Time.UTC(),
			}
			if row.UserAgent.Valid {
				item.UserAgent = &row.UserAgent.String
			}
			items = append(items, item)
		}
		return nil
	})
	return items, err
}

func (i *Identity) RevokeDevice(ctx context.Context, principal auth.Principal, id domain.AuthSessionID, requestID string) error {
	return WithTenantTx(ctx, i.pool, principal.TenantID.String(), func(tx pgx.Tx) error {
		revoked, err := db.New(tx).RevokeAuthDevice(ctx, db.RevokeAuthDeviceParams{
			ID: pgUUID(id), UserID: pgUUID(principal.UserID),
		})
		if err != nil {
			return err
		}
		if revoked == 0 {
			return domain.ErrNotFound
		}
		return recordIdentityAudit(ctx, tx, principal.TenantID, principal.UserID,
			"sign_out", "auth_session", pgUUID(id), requestID, nil)
	})
}
