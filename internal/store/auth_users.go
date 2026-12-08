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
)

const identityUserColumns = `id::text, email::text, name, role, active, version`

func (i *Identity) ListUsers(ctx context.Context, principal auth.Principal, before domain.UserID, limit int) ([]auth.User, error) {
	items := []auth.User{}
	err := WithTenantTx(ctx, i.pool, principal.TenantID.String(), func(tx pgx.Tx) error {
		var cursor *string
		if !before.IsZero() {
			id := before.String()
			cursor = &id
		}
		rows, err := tx.Query(ctx, `SELECT `+identityUserColumns+`
			FROM users WHERE ($1::uuid IS NULL OR id < $1) ORDER BY id DESC LIMIT $2`, cursor, limit)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			user, err := scanIdentityUser(rows)
			if err != nil {
				return err
			}
			items = append(items, user)
		}
		return rows.Err()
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
		user, err = scanIdentityUser(tx.QueryRow(ctx, `INSERT INTO users (id, tenant_id, email, name, role)
			VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING
			RETURNING `+identityUserColumns, input.ID.String(), principal.TenantID.String(), input.Email, input.Name, input.Role))
		if errors.Is(err, pgx.ErrNoRows) {
			user, err = findInvitation(ctx, tx, input.ID, fingerprint)
			return err
		}
		if err != nil {
			return err
		}
		var tenantName string
		if err := tx.QueryRow(ctx, `SELECT name FROM tenants WHERE id = $1 AND status = 'active'`, principal.TenantID.String()).Scan(&tenantName); err != nil {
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
			"user_invited", "user", user.ID.String(), requestID, map[string]any{
				"role": user.Role, "request_hash": fingerprint,
			})
	})
	return user, created, err
}

func findInvitation(ctx context.Context, tx pgx.Tx, id domain.UserID, fingerprint string) (auth.User, error) {
	user, err := scanIdentityUser(tx.QueryRow(ctx, `SELECT `+identityUserColumns+` FROM users WHERE id = $1`, id.String()))
	if errors.Is(err, pgx.ErrNoRows) {
		return auth.User{}, domain.ErrConflict
	}
	if err != nil {
		return auth.User{}, err
	}
	var same bool
	if err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM audit_log WHERE subject_type = 'user'
		AND subject_id = $1 AND action = 'user_invited' AND detail->>'request_hash' = $2)`, id.String(), fingerprint).Scan(&same); err != nil {
		return auth.User{}, err
	}
	if !same {
		return auth.User{}, domain.ErrIdempotencyMismatch
	}
	return user, nil
}

func (i *Identity) UpdateUser(ctx context.Context, principal auth.Principal, input auth.UserUpdate, requestID string) (auth.User, error) {
	var user auth.User
	err := WithTenantTx(ctx, i.pool, principal.TenantID.String(), func(tx pgx.Tx) error {
		activeAdmins, err := lockActiveAdmins(ctx, tx, principal.UserID)
		if err != nil {
			return err
		}
		var hash [32]byte
		if !input.IdempotencyKey.IsZero() {
			hash, err = identityRequestHash("update_user", principal.UserID, input)
			if err != nil {
				return err
			}
			var found bool
			user, found, err = replayUserUpdate(ctx, tx, input.IdempotencyKey, hash)
			if err != nil || found {
				return err
			}
		}
		current, err := scanIdentityUser(tx.QueryRow(ctx, `SELECT `+identityUserColumns+` FROM users WHERE id = $1 FOR UPDATE`, input.ID.String()))
		if errors.Is(err, pgx.ErrNoRows) {
			return domain.ErrNotFound
		}
		if err != nil {
			return err
		}
		if current.Version != input.Version {
			return &domain.VersionMismatchError{Current: current}
		}
		user, err = applyUserPatch(ctx, tx, principal, current, input.Patch, activeAdmins, requestID)
		if err != nil || input.IdempotencyKey.IsZero() {
			return err
		}
		_, err = tx.Exec(ctx, `INSERT INTO idempotency_keys (tenant_id, key, request_hash, status_code, response)
			VALUES ($1, $2, $3, 200, $4)`, principal.TenantID.String(), input.IdempotencyKey.String(), hash[:], user)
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

	next, err := scanIdentityUser(tx.QueryRow(ctx, `UPDATE users SET name = $2, role = $3, active = $4,
		deactivated_at = CASE WHEN $4 THEN NULL ELSE coalesce(deactivated_at, now()) END
		WHERE id = $1 AND (NOT $4 OR anonymized_at IS NULL)
		RETURNING `+identityUserColumns, current.ID.String(), next.Name, next.Role, next.Active))
	if errors.Is(err, pgx.ErrNoRows) {
		return auth.User{}, domain.ErrInvalidTransition
	}
	if err != nil {
		return auth.User{}, err
	}
	if current.Active && !next.Active {
		if err := revokeUserSessions(ctx, tx, current); err != nil {
			return auth.User{}, err
		}
	}
	err = recordIdentityAudit(ctx, tx, principal.TenantID, principal.UserID,
		"user_updated", "user", current.ID.String(), requestID, detail)
	return next, err
}

func revokeUserSessions(ctx context.Context, tx pgx.Tx, user auth.User) error {
	if _, err := tx.Exec(ctx, `UPDATE auth_sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL`, user.ID.String()); err != nil {
		return err
	}
	_, err := tx.Exec(ctx, `UPDATE auth_codes SET used_at = now()
		WHERE email = $1 AND purpose = 'issue' AND sign_in_user_id = $2 AND used_at IS NULL`, user.Email, user.ID.String())
	return err
}

func lockActiveAdmins(ctx context.Context, tx pgx.Tx, actingUserID domain.UserID) (int, error) {
	rows, err := tx.Query(ctx, `SELECT u.id::text FROM users u JOIN tenants t ON t.id = u.tenant_id
		WHERE u.active AND u.role = 'admin' AND t.status = 'active' ORDER BY u.id FOR UPDATE OF u`)
	if err != nil {
		return 0, err
	}
	admins, err := pgx.CollectRows(rows, pgx.RowTo[string])
	if err != nil {
		return 0, err
	}
	for _, id := range admins {
		if id == actingUserID.String() {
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

func replayUserUpdate(ctx context.Context, tx pgx.Tx, key domain.IdempotencyKey, hash [32]byte) (auth.User, bool, error) {
	var user auth.User
	var original, raw []byte
	err := tx.QueryRow(ctx, `SELECT request_hash, response FROM idempotency_keys WHERE key = $1`, key.String()).Scan(&original, &raw)
	if errors.Is(err, pgx.ErrNoRows) {
		return user, false, nil
	}
	if err != nil {
		return user, false, err
	}
	if !bytes.Equal(original, hash[:]) {
		return user, false, domain.ErrIdempotencyMismatch
	}
	if err := json.Unmarshal(raw, &user); err != nil {
		return user, false, fmt.Errorf("decode stored user response: %w", err)
	}
	return user, true, nil
}

func scanIdentityUser(row pgx.Row) (auth.User, error) {
	var user auth.User
	var id string
	if err := row.Scan(&id, &user.Email, &user.Name, &user.Role, &user.Active, &user.Version); err != nil {
		return user, err
	}
	var err error
	user.ID, err = domain.ParseUserID(id)
	return user, err
}
