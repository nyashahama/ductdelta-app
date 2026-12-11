package store

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/netip"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/nyashahama/ductdelta-app/internal/auth"
	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/store/db"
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
		if _, err := lockAndCheckSignInLimit(ctx, tx, "issue", input.Email, input.IP, input.KnownDevice); err != nil {
			return err
		}
		profile, err := lockSignInUser(ctx, tx, input.Email)
		if err != nil && !errors.Is(err, pgx.ErrNoRows) {
			return err
		}
		q := db.New(tx)
		id, err := q.InsertIssuedCode(ctx, db.InsertIssuedCodeParams{
			Email: input.Email, CodeHash: input.Hash[:], RequestedIp: asIP(input.IP), SignInUserID: pgUUID(profile.User.ID),
			KnownDevice: input.KnownDevice,
		})
		if err != nil || profile.User.ID.IsZero() {
			return err
		}
		return i.queue.Insert(ctx, tx, domain.EmailMessage{
			IdempotencyKey: "sign-in:" + id.String(),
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
		attempt, err := lockAndCheckSignInLimit(ctx, tx, "verify", input.Email, input.IP, input.KnownDevice)
		if err != nil {
			return err
		}
		q := db.New(tx)
		if err := q.RecordVerificationAttempt(ctx, db.RecordVerificationAttemptParams{
			Email: input.Email, RequestedIp: asIP(input.IP), KnownDevice: input.KnownDevice,
		}); err != nil {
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
					"sign_in_failed_burst", "user", pgUUID(profile.User.ID), input.RequestID, nil)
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
	q := db.New(tx)
	challenge, err := q.GetLatestAuthCode(ctx, db.GetLatestAuthCodeParams{
		Email: input.Email, SignInUserID: pgUUID(userID),
	})
	if errors.Is(err, pgx.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	matches := input.Matches(challenge.CodeHash)
	if !challenge.Usable.Bool {
		return false, nil
	}
	if !matches {
		return false, q.IncrementCodeAttempts(ctx, challenge.ID)
	}
	return true, q.MarkCodeUsed(ctx, challenge.ID)
}

func createAuthSession(ctx context.Context, tx pgx.Tx, session *auth.Session, input auth.ExchangeCode) error {
	userAgent := strings.ToValidUTF8(strings.ReplaceAll(input.UserAgent, "\x00", ""), "")
	runes := []rune(userAgent)
	if len(runes) > 512 {
		userAgent = string(runes[:512])
	}
	created, err := db.New(tx).InsertAuthSession(ctx, db.InsertAuthSessionParams{
		TenantID: pgUUID(session.Tenant.ID), UserID: pgUUID(session.User.ID),
		TokenHash: input.TokenHash[:], Kind: string(input.Kind), UserAgent: userAgent,
	})
	if err != nil {
		return err
	}
	session.ExpiresAt = created.ExpiresAt.Time.UTC()
	session.Principal = auth.Principal{
		SessionID: domain.AuthSessionID(created.ID.Bytes), UserID: session.User.ID,
		TenantID: session.Tenant.ID, Role: session.User.Role, Kind: input.Kind,
	}
	return recordIdentityAudit(ctx, tx, session.Tenant.ID, session.User.ID,
		"sign_in", "auth_session", created.ID, input.RequestID, nil)
}

func asIP(addr netip.Addr) *netip.Addr {
	if !addr.IsValid() {
		return nil
	}
	ip := addr.Unmap().WithZone("")
	return &ip
}

func lockAndCheckSignInLimit(ctx context.Context, tx pgx.Tx, purpose, address string, addr netip.Addr, known bool) (int64, error) {
	// Each path locks email first, IP second, in distinct advisory namespaces.
	// Unknown emails count too, so a 429 cannot reveal whether an account exists.
	// Devices that signed in to the address before have their own email limit.
	q := db.New(tx)
	if err := q.LockSignInEmail(ctx, address); err != nil {
		return 0, err
	}
	ip := asIP(addr)
	if ip != nil {
		if err := q.LockSignInIP(ctx, ip.String()); err != nil {
			return 0, err
		}
	}
	window, err := q.SignInRateLimit(ctx, db.SignInRateLimitParams{
		Email: address, Purpose: purpose, RequestedIp: ip, KnownDevice: known,
	})
	if err != nil {
		return 0, err
	}
	var retry float64
	if window.EmailCount >= 5 {
		retry = window.EmailWait
	}
	if window.IpCount >= 20 {
		retry = max(retry, window.IpWait)
	}
	if retry > 0 {
		return 0, &domain.RateLimitError{RetryAfter: time.Duration(retry * float64(time.Second))}
	}
	return window.EmailCount + 1, nil
}

func lockSignInUser(ctx context.Context, tx pgx.Tx, email string) (auth.Profile, error) {
	q := db.New(tx)
	identity, err := q.FindSignInIdentity(ctx, email)
	if err != nil {
		return auth.Profile{}, err
	}
	if err := SetTenant(ctx, tx, identity.TenantID.String()); err != nil {
		return auth.Profile{}, err
	}
	row, err := q.LockSignInProfile(ctx, db.LockSignInProfileParams{ID: identity.UserID, Email: email})
	return authProfile(row), err
}

func authProfile(row db.LockSignInProfileRow) auth.Profile {
	return auth.Profile{
		User: auth.User{
			ID: domain.UserID(row.UserID.Bytes), Email: row.Email, Name: row.UserName,
			Role: auth.Role(row.Role), Active: row.Active, Version: int(row.Version),
		},
		Tenant: auth.Tenant{
			ID: domain.TenantID(row.TenantID.Bytes), Name: row.TenantName, TimeZone: row.TimeZone, UnitSystem: row.UnitSystem,
		},
	}
}

func pgUUID[T ~[16]byte](id T) pgtype.UUID {
	return pgtype.UUID{Bytes: id, Valid: id != T{}}
}

func recordIdentityAudit(ctx context.Context, tx pgx.Tx, tenantID domain.TenantID, userID domain.UserID,
	action, subject string, subjectID pgtype.UUID, requestID string, detail map[string]any) error {
	if detail == nil {
		detail = map[string]any{}
	}
	raw, err := json.Marshal(detail)
	if err != nil {
		return err
	}
	err = db.New(tx).InsertIdentityAudit(ctx, db.InsertIdentityAuditParams{
		TenantID: pgUUID(tenantID), UserID: pgUUID(userID), Action: action,
		SubjectType: subject, SubjectID: subjectID, RequestID: requestID, Detail: raw,
	})
	if err != nil {
		return fmt.Errorf("write identity audit: %w", err)
	}
	return nil
}
