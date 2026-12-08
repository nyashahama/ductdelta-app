package store

import (
	"context"
	"errors"
	"fmt"
	"net/netip"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/nyashahama/ductdelta-app/internal/auth"
	"github.com/nyashahama/ductdelta-app/internal/domain"
)

// IdentityEmailQueue inserts email jobs into the same transaction as their purpose.
type IdentityEmailQueue interface {
	Insert(context.Context, pgx.Tx, domain.EmailMessage) error
}

type Identity struct {
	pool  *pgxpool.Pool
	queue IdentityEmailQueue
}

func NewIdentity(pool *pgxpool.Pool, queue IdentityEmailQueue) *Identity {
	return &Identity{pool: pool, queue: queue}
}

func (i *Identity) IssueCode(ctx context.Context, input auth.IssueCode) error {
	return pgx.BeginFunc(ctx, i.pool, func(tx pgx.Tx) error {
		if _, err := lockAndCheckSignInLimit(ctx, tx, "issue", input.Email, input.IP); err != nil {
			return err
		}
		profile, err := lockSignInUser(ctx, tx, input.Email)
		if err != nil && !errors.Is(err, pgx.ErrNoRows) {
			return err
		}
		var userID *string
		if err == nil {
			id := profile.User.ID.String()
			userID = &id
		}
		var id string
		if err := tx.QueryRow(ctx, `INSERT INTO auth_codes (email, code_hash, requested_ip, expires_at, sign_in_user_id, created_at)
			VALUES ($1, $2, $3, clock_timestamp() + interval '10 minutes', $4, clock_timestamp())
			RETURNING id::text`, input.Email, input.Hash[:], asIP(input.IP), userID).Scan(&id); err != nil {
			return err
		}
		if userID == nil {
			return nil
		}
		return i.queue.Insert(ctx, tx, domain.EmailMessage{
			IdempotencyKey: "sign-in:" + id,
			Template:       "sign_in_code",
			To:             profile.User.Email,
			Vars:           map[string]string{"SealedCode": input.SealedCode},
		})
	})
}

func (i *Identity) ExchangeCode(ctx context.Context, input auth.ExchangeCode) (auth.Session, error) {
	var session auth.Session
	var invalid bool
	err := pgx.BeginFunc(ctx, i.pool, func(tx pgx.Tx) error {
		attempt, err := lockAndCheckSignInLimit(ctx, tx, "verify", input.Email, input.IP)
		if err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `INSERT INTO auth_codes (email, code_hash, requested_ip, expires_at, purpose, created_at)
			VALUES ($1, decode(repeat('00', 32), 'hex'), $2, clock_timestamp(), 'verify', clock_timestamp())`, input.Email, asIP(input.IP)); err != nil {
			return err
		}
		profile, err := lockSignInUser(ctx, tx, input.Email)
		if errors.Is(err, pgx.ErrNoRows) {
			invalid = true
			return nil
		}
		if err != nil {
			return err
		}
		session.Profile = profile
		valid, err := redeemAuthCode(ctx, tx, input, profile.User.ID)
		if err != nil {
			return err
		}
		if !valid {
			invalid = true
			if attempt == 5 {
				return recordIdentityAudit(ctx, tx, profile.Tenant.ID, profile.User.ID,
					"sign_in_failed_burst", "user", profile.User.ID.String(), input.RequestID, nil)
			}
			return nil
		}
		return createAuthSession(ctx, tx, &session, input)
	})
	if err != nil {
		return auth.Session{}, err
	}
	if invalid {
		return auth.Session{}, domain.ErrInvalidCode
	}
	return session, nil
}

func redeemAuthCode(ctx context.Context, tx pgx.Tx, input auth.ExchangeCode, userID domain.UserID) (bool, error) {
	var codeID string
	var hash []byte
	var usable bool
	err := tx.QueryRow(ctx, `SELECT id::text, code_hash, used_at IS NULL
		AND expires_at > clock_timestamp() AND attempts < 5 AND (sign_in_user_id = $2) IS TRUE
		FROM auth_codes WHERE email = $1 AND purpose = 'issue'
		ORDER BY created_at DESC, id DESC LIMIT 1 FOR UPDATE`, input.Email, userID.String()).Scan(&codeID, &hash, &usable)
	if errors.Is(err, pgx.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	matches := input.Matches(hash)
	if !usable {
		return false, nil
	}
	if !matches {
		_, err = tx.Exec(ctx, `UPDATE auth_codes SET attempts = attempts + 1 WHERE id = $1`, codeID)
		return false, err
	}
	_, err = tx.Exec(ctx, `UPDATE auth_codes SET used_at = clock_timestamp() WHERE id = $1`, codeID)
	return true, err
}

func createAuthSession(ctx context.Context, tx pgx.Tx, session *auth.Session, input auth.ExchangeCode) error {
	userAgent := strings.ToValidUTF8(strings.ReplaceAll(input.UserAgent, "\x00", ""), "")
	runes := []rune(userAgent)
	if len(runes) > 512 {
		userAgent = string(runes[:512])
	}
	var sessionID string
	err := tx.QueryRow(ctx, `INSERT INTO auth_sessions (tenant_id, user_id, token_hash, kind, user_agent, expires_at, absolute_expires_at)
		VALUES ($1, $2, $3, $4, NULLIF($5, ''),
			now() + CASE WHEN $4 = 'cookie' THEN interval '12 hours' ELSE interval '30 days' END,
			now() + CASE WHEN $4 = 'cookie' THEN interval '7 days' ELSE interval '90 days' END)
		RETURNING id::text, expires_at`, session.Tenant.ID.String(), session.User.ID.String(), input.TokenHash[:],
		input.Kind, userAgent).Scan(&sessionID, &session.ExpiresAt)
	if err != nil {
		return err
	}
	id, err := domain.ParseAuthSessionID(sessionID)
	if err != nil {
		return err
	}
	session.ExpiresAt = session.ExpiresAt.UTC()
	session.Principal = auth.Principal{
		SessionID: id, UserID: session.User.ID, TenantID: session.Tenant.ID, Role: session.User.Role, Kind: input.Kind,
	}
	return recordIdentityAudit(ctx, tx, session.Tenant.ID, session.User.ID,
		"sign_in", "auth_session", sessionID, input.RequestID, nil)
}

func asIP(addr netip.Addr) *string {
	if !addr.IsValid() {
		return nil
	}
	ip := addr.Unmap().WithZone("").String()
	return &ip
}

func lockAndCheckSignInLimit(ctx context.Context, tx pgx.Tx, purpose, address string, addr netip.Addr) (int, error) {
	// Each path locks email first, IP second, in distinct advisory namespaces.
	// Unknown emails count too, so a 429 cannot reveal whether an account exists.
	if _, err := tx.Exec(ctx, `SELECT pg_advisory_xact_lock(2011, hashtext($1))`, address); err != nil {
		return 0, err
	}
	ip := asIP(addr)
	if ip != nil {
		if _, err := tx.Exec(ctx, `SELECT pg_advisory_xact_lock(2012, hashtext($1))`, *ip); err != nil {
			return 0, err
		}
	}
	var emailCount, ipCount int
	var emailWait, ipWait float64
	err := tx.QueryRow(ctx, `WITH cutoff AS (SELECT clock_timestamp() AS at),
	e AS (SELECT count(*) AS n, extract(epoch FROM min(created_at) + interval '1 hour' - (SELECT at FROM cutoff)) AS wait
		FROM auth_codes WHERE email = $1 AND purpose = $3 AND created_at > (SELECT at FROM cutoff) - interval '1 hour'),
	p AS (SELECT count(*) AS n, extract(epoch FROM min(created_at) + interval '1 hour' - (SELECT at FROM cutoff)) AS wait
		FROM auth_codes WHERE requested_ip = $2 AND purpose = $3 AND created_at > (SELECT at FROM cutoff) - interval '1 hour')
	SELECT e.n, p.n, coalesce(e.wait, 0)::float8, coalesce(p.wait, 0)::float8 FROM e, p`,
		address, ip, purpose).Scan(&emailCount, &ipCount, &emailWait, &ipWait)
	if err != nil {
		return 0, err
	}
	var retry float64
	if emailCount >= 5 {
		retry = emailWait
	}
	if ipCount >= 20 {
		retry = max(retry, ipWait)
	}
	if retry > 0 {
		return 0, &domain.RateLimitError{RetryAfter: time.Duration(retry * float64(time.Second))}
	}
	return emailCount + 1, nil
}

func lockSignInUser(ctx context.Context, tx pgx.Tx, email string) (auth.Profile, error) {
	var tenantID, userID string
	if err := tx.QueryRow(ctx, `SELECT tenant_id::text, user_id::text FROM find_sign_in_user($1)`, email).
		Scan(&tenantID, &userID); err != nil {
		return auth.Profile{}, err
	}
	if err := SetTenant(ctx, tx, tenantID); err != nil {
		return auth.Profile{}, err
	}
	return scanProfile(tx.QueryRow(ctx, `SELECT `+identityProfileColumns+`
		FROM users u JOIN tenants t ON t.id = u.tenant_id
		WHERE u.id = $1 AND u.email = $2 AND u.active AND t.status = 'active' FOR UPDATE OF u`, userID, email))
}

const identityProfileColumns = `u.id::text, u.email::text, u.name, u.role, u.active, u.version,
	t.id::text, t.name, t.time_zone, t.unit_system`

func scanProfile(row pgx.Row) (auth.Profile, error) {
	var profile auth.Profile
	var userID, tenantID string
	err := row.Scan(&userID, &profile.User.Email, &profile.User.Name, &profile.User.Role, &profile.User.Active, &profile.User.Version,
		&tenantID, &profile.Tenant.Name, &profile.Tenant.TimeZone, &profile.Tenant.UnitSystem)
	if err != nil {
		return profile, err
	}
	profile.User.ID, err = domain.ParseUserID(userID)
	if err != nil {
		return profile, err
	}
	profile.Tenant.ID, err = domain.ParseTenantID(tenantID)
	return profile, err
}

func recordIdentityAudit(ctx context.Context, tx pgx.Tx, tenantID domain.TenantID, userID domain.UserID,
	action, subject, subjectID, requestID string, detail map[string]any) error {
	if detail == nil {
		detail = map[string]any{}
	}
	_, err := tx.Exec(ctx, `INSERT INTO audit_log (tenant_id, user_id, action, subject_type, subject_id, request_id, detail)
		VALUES ($1, $2, $3, $4, $5, NULLIF($6, ''), $7)`, tenantID.String(), userID.String(),
		action, subject, subjectID, requestID, detail)
	if err != nil {
		return fmt.Errorf("write identity audit: %w", err)
	}
	return nil
}
