package store

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"

	"github.com/jackc/pgx/v5"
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
	var created bool
	err := WithTenantTx(ctx, i.pool, principal.TenantID.String(), func(tx pgx.Tx) error {
		if _, err := lockActiveAdmins(ctx, tx, principal.UserID); err != nil {
			return err
		}
		hash, err := identityRequestHash("invite_user", principal.UserID, input)
		if err != nil {
			return err
		}
		fingerprint := hex.EncodeToString(hash[:])
		q := db.New(tx)
		inserted, err := q.InsertInvitedUser(ctx, db.InsertInvitedUserParams{
			ID: pgUUID(input.ID), TenantID: pgUUID(principal.TenantID),
			Email: input.Email, Name: input.Name, Role: string(input.Role),
		})
		if errors.Is(err, pgx.ErrNoRows) {
			user, err = findInvitation(ctx, q, input.ID, fingerprint)
			return err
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
	return user, created, err
}

func findInvitation(ctx context.Context, q *db.Queries, id domain.UserID, fingerprint string) (auth.User, error) {
	row, err := q.GetIdentityUser(ctx, pgUUID(id))
	if errors.Is(err, pgx.ErrNoRows) {
		return auth.User{}, domain.ErrConflict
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
		q := db.New(tx)
		var hash [32]byte
		if !input.IdempotencyKey.IsZero() {
			hash, err = identityRequestHash("update_user", principal.UserID, input)
			if err != nil {
				return err
			}
			var found bool
			user, found, err = replayUserUpdate(ctx, q, input.IdempotencyKey, hash)
			if err != nil || found {
				return err
			}
		}
		row, err := q.LockIdentityUser(ctx, pgUUID(input.ID))
		if errors.Is(err, pgx.ErrNoRows) {
			return domain.ErrNotFound
		}
		if err != nil {
			return err
		}
		current := identityUser(row)
		if current.Version != input.Version {
			return &domain.VersionMismatchError{Current: current}
		}
		user, err = applyUserPatch(ctx, tx, principal, current, input.Patch, activeAdmins, requestID)
		if err != nil || input.IdempotencyKey.IsZero() {
			return err
		}
		raw, err := json.Marshal(user)
		if err != nil {
			return err
		}
		return q.InsertIdentityUpdateResponse(ctx, db.InsertIdentityUpdateResponseParams{
			TenantID: pgUUID(principal.TenantID), Key: pgUUID(input.IdempotencyKey), RequestHash: hash[:], Response: raw,
		})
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

func identityRequestHash(operation string, actor domain.UserID, input any) ([32]byte, error) {
	data, err := json.Marshal(input)
	if err != nil {
		return [32]byte{}, fmt.Errorf("marshal identity request: %w", err)
	}
	return sha256.Sum256(append([]byte(operation+":"+actor.String()+":"), data...)), nil
}

func replayUserUpdate(ctx context.Context, q *db.Queries, key domain.IdempotencyKey, hash [32]byte) (auth.User, bool, error) {
	var user auth.User
	stored, err := q.GetIdentityUpdateResponse(ctx, pgUUID(key))
	if errors.Is(err, pgx.ErrNoRows) {
		return user, false, nil
	}
	if err != nil {
		return user, false, err
	}
	if !bytes.Equal(stored.RequestHash, hash[:]) {
		return user, false, domain.ErrIdempotencyMismatch
	}
	if err := json.Unmarshal(stored.Response, &user); err != nil {
		return user, false, fmt.Errorf("decode stored user response: %w", err)
	}
	return user, true, nil
}

func identityUser(row db.User) auth.User {
	return auth.User{
		ID: domain.UserID(row.ID.Bytes), Email: row.Email, Name: row.Name,
		Role: auth.Role(row.Role), Active: row.Active, Version: int(row.Version),
	}
}
