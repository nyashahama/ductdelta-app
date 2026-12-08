package store

import (
	"bytes"
	"context"
	"errors"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/store/db"
)

// EmailLedger fences one logical message across workers and provider changes.
type EmailLedger struct{ pool *pgxpool.Pool }

func NewEmailLedger(pool *pgxpool.Pool) *EmailLedger { return &EmailLedger{pool: pool} }

func (s *EmailLedger) Claim(ctx context.Context, reference string, fingerprint, providerScope [32]byte,
	provider string, alreadyAttempted bool) (domain.EmailDeliveryClaim, error) {
	var claim domain.EmailDeliveryClaim
	err := pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		q := db.New(tx)
		initial := domain.EmailInFlight
		if alreadyAttempted && provider != "log" {
			// A queue attempt predating the ledger may already have sent via the old provider.
			initial = domain.EmailHeld
		}
		first, err := q.RecordFirstDeliveryClaim(ctx, db.RecordFirstDeliveryClaimParams{
			Reference: reference, PayloadFingerprint: fingerprint[:], Provider: provider, ProviderScope: providerScope[:], Status: string(initial),
		})
		if err == nil {
			claim.State = initial
			if initial == domain.EmailInFlight {
				claim = dispatchClaim(first.AttemptID)
			}
			return nil
		}
		if !errors.Is(err, pgx.ErrNoRows) {
			return err
		}
		prior, err := q.LockEmailDelivery(ctx, reference)
		if err != nil {
			return err
		}
		if !bytes.Equal(prior.EmailDelivery.PayloadFingerprint, fingerprint[:]) {
			return domain.ErrIdempotencyMismatch
		}
		claim, err = resumeEmailClaim(ctx, q, reference, provider, providerScope, prior)
		return err
	})
	return claim, err
}

func resumeEmailClaim(ctx context.Context, q *db.Queries, reference, provider string,
	providerScope [32]byte, prior db.LockEmailDeliveryRow) (domain.EmailDeliveryClaim, error) {
	state := domain.EmailDeliveryState(prior.EmailDelivery.Status)
	sameResendWindow := provider == "resend" && prior.EmailDelivery.Provider == provider && !prior.DedupExpired &&
		bytes.Equal(prior.EmailDelivery.ProviderScope, providerScope[:])
	switch state {
	case domain.EmailAccepted, domain.EmailHeld, domain.EmailRejected:
		return domain.EmailDeliveryClaim{State: state}, nil
	case domain.EmailInFlight:
		if prior.ActiveClaim {
			return domain.EmailDeliveryClaim{State: domain.EmailInFlight}, nil
		}
		fallthrough
	case domain.EmailDedupRetry:
		if !sameResendWindow {
			return domain.EmailDeliveryClaim{State: domain.EmailHeld}, q.HoldEmailDelivery(ctx, reference)
		}
	}
	token, err := q.AdvanceEmailDeliveryClaim(ctx, db.AdvanceEmailDeliveryClaimParams{Provider: provider, ProviderScope: providerScope[:], Reference: reference})
	claim := dispatchClaim(token)
	claim.PriorUncertainty = state == domain.EmailInFlight || state == domain.EmailDedupRetry
	return claim, err
}

func dispatchClaim(token pgtype.UUID) domain.EmailDeliveryClaim {
	return domain.EmailDeliveryClaim{State: domain.EmailDispatch, Token: domain.AttemptID(token.Bytes)}
}

func (s *EmailLedger) Finish(ctx context.Context, reference string, token domain.AttemptID,
	state domain.EmailDeliveryState, messageID string) error {
	result, err := db.New(s.pool).FinishEmailDeliveryClaim(ctx, db.FinishEmailDeliveryClaimParams{
		Reference: reference, AttemptID: pgUUID(token), Status: string(state),
		ProviderMessageID: pgtype.Text{String: messageID, Valid: messageID != ""},
	})
	if err != nil {
		return err
	}
	if result == 0 {
		return domain.ErrConflict
	}
	return nil
}

func EmailDeliveryStatus(ctx context.Context, dsn, reference string) (domain.EmailDeliveryReport, error) {
	pool, err := openOwnerPool(ctx, dsn)
	if err != nil {
		return domain.EmailDeliveryReport{}, err
	}
	defer pool.Close()
	row, err := db.New(pool).ReadEmailDelivery(ctx, reference)
	if err != nil {
		return domain.EmailDeliveryReport{}, fieldNotFound(err)
	}
	return emailReport(row), nil
}

// ConfirmEmailAcceptance records positive provider evidence. It never releases
// a held key for sending, including when the provider has no matching record.
func ConfirmEmailAcceptance(ctx context.Context, dsn, reference, provider, messageID string) (domain.EmailDeliveryReport, error) {
	pool, err := openOwnerPool(ctx, dsn)
	if err != nil {
		return domain.EmailDeliveryReport{}, err
	}
	defer pool.Close()
	var report domain.EmailDeliveryReport
	err = pgx.BeginFunc(ctx, pool, func(tx pgx.Tx) error {
		q := db.New(tx)
		updated, err := q.ReconcileEmailAcceptance(ctx, db.ReconcileEmailAcceptanceParams{
			Reference: reference, Provider: provider, ProviderMessageID: pgtype.Text{String: messageID, Valid: true},
		})
		if err != nil {
			return err
		}
		row, err := q.ReadEmailDelivery(ctx, reference)
		if err != nil {
			return fieldNotFound(err)
		}
		if updated == 0 && (row.Status != string(domain.EmailAccepted) || row.Provider != provider || row.ProviderMessageID.String != messageID) {
			return domain.ErrInvalidTransition
		}
		report = emailReport(row)
		return nil
	})
	return report, err
}

func emailReport(row db.EmailDelivery) domain.EmailDeliveryReport {
	return domain.EmailDeliveryReport{
		Reference: row.Reference, Provider: row.Provider, State: domain.EmailDeliveryState(row.Status),
		MessageID: nullableFieldText(row.ProviderMessageID), UpdatedAt: row.UpdatedAt.Time.UTC(), ReconciledAt: nullableFieldTime(row.ReconciledAt),
	}
}
