package store

import (
	"context"
	"encoding/json"
	"errors"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/observe"
)

// Claim takes over an expired lease with a new attempt token.
func (s *Sessions) Claim(ctx context.Context, tenant domain.TenantID, id domain.SessionID) (*domain.StepLease, error) {
	var lease *domain.StepLease
	err := WithTenantTx(ctx, s.pool, tenant.String(), func(tx pgx.Tx) error {
		var seq int64
		err := tx.QueryRow(ctx, `SELECT pending_step_for_seq FROM sessions WHERE id=$1 AND status='active'
		       AND pending_step_lease_until<=now() FOR UPDATE SKIP LOCKED`, id.String()).Scan(&seq)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil
		}
		if err != nil {
			return err
		}
		lease, err = newStepLease(ctx, tx, id, seq)
		return err
	})
	if err == nil && lease != nil {
		observe.Lease()
	}
	return lease, err
}

func (s *Sessions) Heartbeat(ctx context.Context, tenant domain.TenantID, id domain.SessionID, lease domain.StepLease) (bool, error) {
	var renewed bool
	err := WithTenantTx(ctx, s.pool, tenant.String(), func(tx pgx.Tx) error {
		tag, err := tx.Exec(ctx, `UPDATE sessions SET pending_step_lease_until=clock_timestamp()+interval '60 seconds'
			WHERE id=$1 AND status='active' AND pending_step_for_seq=$2 AND pending_step_attempt=$3`,
			id.String(), lease.ForSeq, lease.AttemptID.String())
		renewed = tag.RowsAffected() == 1
		return err
	})
	return renewed, err
}

func (r sessionRow) holds(lease domain.StepLease) bool {
	return r.Status == domain.SessionActive && r.leaseSeq != nil && *r.leaseSeq == lease.ForSeq &&
		r.attempt != nil && *r.attempt == lease.AttemptID.String()
}

// Publish persists a step only while its attempt still owns the lease. Lost work
// is preserved as a superseded card and cannot advance the session state.
func (s *Sessions) Publish(ctx context.Context, tenant domain.TenantID, id domain.SessionID, lease domain.StepLease, card domain.StepCardPayload) (bool, error) {
	var won bool
	err := WithTenantTx(ctx, s.pool, tenant.String(), func(tx pgx.Tx) error {
		row, err := getSessionRow(ctx, tx, id, true)
		if err != nil {
			return err
		}
		if err := row.load(ctx, tx); err != nil {
			return err
		}
		eventID := domain.EventID(lease.AttemptID)
		for _, prior := range row.Events {
			if prior.ID == eventID {
				won = prior.Kind == domain.EventStepCard
				return nil
			}
		}
		won = row.holds(lease)
		event := domain.Event{ID: eventID, Actor: domain.ActorBrain, Kind: domain.EventStepCard}
		card.PayloadVersion, card.ForSeq = domain.PayloadVersion{V: 1}, lease.ForSeq
		if won {
			event.Payload, err = json.Marshal(card)
		} else {
			event.Kind = domain.EventSupersededCard
			supersededBy := row.nextSeq - 1
			if row.leaseSeq != nil {
				supersededBy = *row.leaseSeq
			}
			event.Payload, err = json.Marshal(domain.SupersededCardPayload{StepCardPayload: card, SupersededBySeq: supersededBy})
		}
		if err != nil {
			return err
		}
		_, err = appendEvent(ctx, tx, tenant, row, event, false)
		return err
	})
	return won, err
}

func (s *Sessions) Fail(ctx context.Context, tenant domain.TenantID, id domain.SessionID, lease domain.StepLease, code, message string) error {
	return WithTenantTx(ctx, s.pool, tenant.String(), func(tx pgx.Tx) error {
		row, err := getSessionRow(ctx, tx, id, true)
		if err != nil || !row.holds(lease) {
			return err
		}
		if err := row.load(ctx, tx); err != nil {
			return err
		}
		event := domain.Event{ID: domain.EventID(lease.AttemptID), Actor: domain.ActorSystem, Kind: domain.EventError}
		event.Payload, err = json.Marshal(domain.ErrorPayload{
			PayloadVersion: domain.PayloadVersion{V: 1}, ForSeq: lease.ForSeq, Code: code, Message: message,
		})
		if err != nil {
			return err
		}
		_, err = appendEvent(ctx, tx, tenant, row, event, false)
		return err
	})
}

// AbandonIdle rechecks the idle cutoff under the session lock before appending.
func (s *Sessions) AbandonIdle(ctx context.Context, tenant domain.TenantID, id domain.SessionID) error {
	return WithTenantTx(ctx, s.pool, tenant.String(), func(tx pgx.Tx) error {
		row, err := getSessionRow(ctx, tx, id, true)
		if err != nil {
			return err
		}
		var idle bool
		err = tx.QueryRow(ctx, "SELECT status IN ('active','concluded') AND last_activity_at<now()-interval '7 days' FROM sessions WHERE id=$1", id.String()).Scan(&idle)
		if err != nil || !idle {
			return err
		}
		if err := row.load(ctx, tx); err != nil {
			return err
		}
		newID, err := uuid.NewV7()
		if err != nil {
			return err
		}
		event := domain.Event{ID: domain.EventID(newID), Actor: domain.ActorSystem, Kind: domain.EventAbandoned,
			Payload: json.RawMessage(`{"v":1,"reason":"idle_timeout"}`)}
		_, err = appendEvent(ctx, tx, tenant, row, event, false)
		return err
	})
}
