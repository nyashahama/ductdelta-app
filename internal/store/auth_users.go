package store

import (
	"context"
	"encoding/hex"
	"errors"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/nyashahama/ductdelta-app/internal/auth"
	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/store/db"
)

func (i *Identity) ListUsers(ctx context.Context, principal auth.Principal, before domain.UserID, limit int) ([]auth.User, error) {
	if limit < 1 || limit > 101 {
		return nil, domain.ErrBadRequest
	}
	items := []auth.User{}
	err := WithTenantTx(ctx, i.pool, principal.TenantID.String(), func(tx pgx.Tx) error {
		rows, err := db.New(tx).ListTenantUsers(ctx, db.ListTenantUsersParams{
			BeforeID: pgUUID(before), PageSize: int64(limit),
		})
		if err != nil {
			return err
		}
		for _, row := range rows {
			items = append(items, identityUser(row))
		}
		return nil
	})
	return items, err
}

func (i *Identity) InviteUser(ctx context.Context, principal auth.Principal, input auth.Invitation, requestID string) (auth.User, bool, error) {
	var user auth.User
	var created, rejected bool
	err := WithTenantTx(ctx, i.pool, principal.TenantID.String(), func(tx pgx.Tx) error {
		if _, err := lockActiveAdmins(ctx, tx, principal.UserID); err != nil {
			return err
		}
		hash, err := requestHash("invite_user", principal.UserID, input)
		if err != nil {
			return err
		}
		fingerprint := hex.EncodeToString(hash[:])
		q := db.New(tx)
		// Addresses are unique across tenants, so a rejected invite shows the
		// address is in use. Past the cap every invite waits, whatever the address.
		recent, err := q.RecentInviteRejections(ctx)
		if err != nil {
			return err
		}
		if recent.Rejected >= maxInviteRejections {
			return &domain.RateLimitError{RetryAfter: time.Duration(recent.Wait * float64(time.Second))}
		}
		inserted, err := q.InsertInvitedUser(ctx, db.InsertInvitedUserParams{
			ID: pgUUID(input.ID), TenantID: pgUUID(principal.TenantID),
			Email: input.Email, Name: input.Name, Role: string(input.Role),
		})
		if errors.Is(err, pgx.ErrNoRows) {
			user, err = findInvitation(ctx, q, input.ID, fingerprint)
			if !errors.Is(err, errAddressInUse) {
				return err
			}
			rejected = true
			return recordIdentityAudit(ctx, tx, principal.TenantID, principal.UserID,
				"user_invite_rejected", "user", pgtype.UUID{}, requestID, map[string]any{"email": input.Email})
		}
		if err != nil {
			return err
		}
		user = identityUser(inserted)
		tenantName, err := q.GetActiveTenantName(ctx, pgUUID(principal.TenantID))
		if err != nil {
			return err
		}
		if err := i.queue.Insert(ctx, tx, domain.EmailMessage{
			IdempotencyKey: "invite:" + user.ID.String(),
			Template:       "user_invite",
			To:             user.Email,
			Vars:           map[string]string{"TenantName": tenantName, "Role": string(user.Role)},
		}); err != nil {
			return err
		}
		created = true
		return recordIdentityAudit(ctx, tx, principal.TenantID, principal.UserID,
			"user_invited", "user", pgUUID(user.ID), requestID, map[string]any{
				"role": user.Role, "request_hash": fingerprint,
			})
	})
	if err == nil && rejected {
		err = domain.ErrConflict
	}
	return user, created, err
}

// maxInviteRejections caps rejected invites per tenant in 24 hours.
const maxInviteRejections = 10

// errAddressInUse marks an invite whose new ID collided on its address.
var errAddressInUse = errors.New("address in use")

func findInvitation(ctx context.Context, q *db.Queries, id domain.UserID, fingerprint string) (auth.User, error) {
	row, err := q.GetIdentityUser(ctx, pgUUID(id))
	if errors.Is(err, pgx.ErrNoRows) {
		return auth.User{}, errAddressInUse
	}
	if err != nil {
		return auth.User{}, err
	}
	same, err := q.HasInvitationFingerprint(ctx, db.HasInvitationFingerprintParams{
		SubjectID: pgUUID(id), RequestHash: fingerprint,
	})
	if err != nil {
		return auth.User{}, err
	}
	if !same {
		return auth.User{}, domain.ErrIdempotencyMismatch
	}
	return identityUser(row), nil
}

func (i *Identity) UpdateUser(ctx context.Context, principal auth.Principal, input auth.UserUpdate, requestID string) (auth.User, error) {
	var user auth.User
	err := WithTenantTx(ctx, i.pool, principal.TenantID.String(), func(tx pgx.Tx) error {
		activeAdmins, err := lockActiveAdmins(ctx, tx, principal.UserID)
		if err != nil {
			return err
		}
		user, _, err = ReplayMutation(ctx, tx, principal, input.IdempotencyKey, "update_user", input, func() (auth.User, int, error) {
			row, err := db.New(tx).LockIdentityUser(ctx, pgUUID(input.ID))
			if errors.Is(err, pgx.ErrNoRows) {
				return auth.User{}, 0, domain.ErrNotFound
			}
			if err != nil {
				return auth.User{}, 0, err
			}
			current := identityUser(row)
			if current.Version != input.Version {
				return auth.User{}, 0, &domain.VersionMismatchError{Current: current}
			}
			updated, err := applyUserPatch(ctx, tx, principal, current, input.Patch, activeAdmins, requestID)
			return updated, 200, err
		})
		return err
	})
	return user, err
}

func applyUserPatch(ctx context.Context, tx pgx.Tx, principal auth.Principal, current auth.User,
	patch auth.UserPatch, activeAdmins int, requestID string) (auth.User, error) {
	next := current
	detail := map[string]any{}
	if patch.Name != nil && *patch.Name != current.Name {
		next.Name = *patch.Name
		detail["name_changed"] = true
	}
	if patch.Role != nil && *patch.Role != current.Role {
		next.Role = *patch.Role
		detail["previous_role"] = current.Role
		detail["role"] = next.Role
	}
	if patch.Active != nil && *patch.Active != current.Active {
		next.Active = *patch.Active
		detail["active"] = next.Active
	}
	if len(detail) == 0 {
		return current, nil
	}
	if !next.Active && current.ID == principal.UserID {
		return auth.User{}, domain.ErrInvalidTransition
	}
	if current.Active && current.Role == auth.Admin && activeAdmins == 1 && (!next.Active || next.Role != auth.Admin) {
		return auth.User{}, domain.ErrInvalidTransition
	}

	q := db.New(tx)
	updated, err := q.UpdateIdentityUser(ctx, db.UpdateIdentityUserParams{
		ID: pgUUID(current.ID), Name: next.Name, Role: string(next.Role), Active: next.Active,
	})
	if errors.Is(err, pgx.ErrNoRows) {
		return auth.User{}, domain.ErrInvalidTransition
	}
	if err != nil {
		return auth.User{}, err
	}
	next = identityUser(updated)
	if current.Active && !next.Active {
		if err := revokeUserSessions(ctx, q, current); err != nil {
			return auth.User{}, err
		}
	}
	err = recordIdentityAudit(ctx, tx, principal.TenantID, principal.UserID,
		"user_updated", "user", pgUUID(current.ID), requestID, detail)
	return next, err
}

func revokeUserSessions(ctx context.Context, q *db.Queries, user auth.User) error {
	if err := q.RevokeUserSessions(ctx, pgUUID(user.ID)); err != nil {
		return err
	}
	return q.InvalidateUserCodes(ctx, db.InvalidateUserCodesParams{
		Email: user.Email, SignInUserID: pgUUID(user.ID),
	})
}

func lockActiveAdmins(ctx context.Context, tx pgx.Tx, actingUserID domain.UserID) (int, error) {
	admins, err := db.New(tx).LockActiveTenantAdmins(ctx)
	if err != nil {
		return 0, err
	}
	for _, id := range admins {
		if id.Bytes == actingUserID {
			return len(admins), nil
		}
	}
	return 0, domain.ErrForbidden
}

func identityUser(row db.User) auth.User {
	return auth.User{
		ID: domain.UserID(row.ID.Bytes), Email: row.Email, Name: row.Name,
		Role: auth.Role(row.Role), Active: row.Active, Version: int(row.Version),
	}
}
