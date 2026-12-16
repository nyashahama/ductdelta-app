package store

import (
	"context"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/nyashahama/ductdelta-app/internal/auth"
	"github.com/nyashahama/ductdelta-app/internal/domain"
)

func (s *Sessions) Append(ctx context.Context, p auth.Principal, id domain.SessionID, event domain.Event) (SessionChange, error) {
	var result SessionChange
	if p.TenantID.IsZero() || p.UserID.IsZero() {
		return result, domain.ErrUnauthenticated
	}
	if !techEvent(event.Kind) {
		return result, domain.ErrInvalidTransition
	}
	err := WithTenantTx(ctx, s.pool, p.TenantID.String(), func(tx pgx.Tx) error {
		row, err := getSessionRow(ctx, tx, id, true)
		if err != nil {
			return err
		}
		if err := sessionAccess(p, row.owner, true); err != nil {
			return err
		}
		if err := row.load(ctx, tx); err != nil {
			return err
		}

		event.Actor, event.ActorUserID = domain.ActorTech, &p.UserID
		if event.Kind == domain.EventConclusionAccepted || event.Kind == domain.EventConclusionRejected {
			if err := conclusionCard(&event, row); err != nil {
				return err
			}
		}
		if event.Kind == domain.EventCorrection {
			if err := resolveCorrection(&event, row.Events); err != nil {
				return err
			}
		}
		existing, err := duplicateEvent(ctx, tx, row, event)
		if err != nil {
			return err
		}
		if event.Kind == domain.EventAbandoned {
			row.EquipmentAtStart, err = sessionEquipmentAtStart(ctx, tx, p.TenantID, id)
			if err != nil {
				return err
			}
		}
		if existing != nil {
			result = SessionChange{StoredSession: row.StoredSession, Event: existing}
			return nil
		}
		if row.Status == domain.SessionClosed || row.Status == domain.SessionAbandoned {
			return domain.ErrInvalidTransition
		}
		if err := domain.ValidateFieldAction(row.State, row.Events, event); err != nil {
			return err
		}
		takeLease, err := techEventLease(ctx, tx, row, event, p.UserID)
		if err != nil {
			return err
		}
		stopped := domain.UnsafeFrom(row.Events) != 0
		report := domain.UnsafeTarget(event) != 0
		if stopped || report {
			takeLease = false
		}
		if takeLease && row.State.StepNumber > domain.MaxSessionSteps {
			return domain.ErrInvalidTransition
		}
		result, err = appendEvent(ctx, tx, p.TenantID, row, event, takeLease)
		if err == nil && ((report && !stopped) || (stopped && event.Kind == domain.EventCorrection && result.State.Awaiting == nil)) {
			result, err = appendSafetyStop(ctx, tx, p.TenantID, result)
		}
		return err
	})
	return result, err
}

// Save both events under the session lock. The stop revokes any outstanding
// lease and wakes stream readers. The receipt must acknowledge the phone's ID.
func appendSafetyStop(ctx context.Context, tx pgx.Tx, tenant domain.TenantID, change SessionChange) (SessionChange, error) {
	id, err := uuid.NewV7()
	if err != nil {
		return SessionChange{}, err
	}
	card := domain.TechnicianStop()
	payload, err := json.Marshal(domain.StepCardPayload{
		PayloadVersion: domain.PayloadVersion{V: 1}, ForSeq: change.Event.Seq, StepNumber: change.StepCount + 1,
		Card: card.StepCard, Validation: card.CardValidation, SourcesSeen: []string{}, LLMCallIDs: []string{},
	})
	if err != nil {
		return SessionChange{}, err
	}
	row := sessionRow{StoredSession: change.StoredSession, nextSeq: change.Event.Seq + 1}
	result, err := appendEvent(ctx, tx, tenant, row, domain.Event{
		ID: domain.EventID(id), Kind: domain.EventStepCard, Actor: domain.ActorSystem, Payload: payload,
	}, false)
	result.Event = change.Event
	return result, err
}

func techEvent(kind domain.EventKind) bool {
	switch kind {
	case domain.EventPhoto, domain.EventAudio, domain.EventReading, domain.EventAnswer, domain.EventSkip,
		domain.EventCorrection, domain.EventFeedback, domain.EventNote, domain.EventResumed, domain.EventAbandoned,
		domain.EventConclusionAccepted, domain.EventConclusionRejected:
		return true
	}
	return false
}

// Resolve under the session lock, before matching a retry or running the
// reducer. An ID from another visit cannot be resolved in this event list.
func resolveCorrection(event *domain.Event, events []domain.Event) error {
	var input domain.CorrectionInput
	if err := json.Unmarshal(event.Payload, &input); err != nil {
		return domain.ErrBadRequest
	}
	if (input.CorrectsSeq == nil) == (input.CorrectsEventID == nil) {
		return domain.ErrValidation
	}
	resolved := domain.CorrectionPayload{PayloadVersion: input.PayloadVersion, Replacement: input.Replacement}
	if input.CorrectsSeq != nil {
		resolved.CorrectsSeq = *input.CorrectsSeq
	}
	// Resolve references, but leave the current-value check to the reducer.
	// An accepted write can be retried even after another correction.
	for _, prior := range events {
		if input.CorrectsEventID != nil && *input.CorrectsEventID == prior.ID &&
			(prior.Kind == domain.EventReading || prior.Kind == domain.EventAnswer) {
			resolved.CorrectsSeq = prior.Seq
		}
		if input.ExpectedResultID != nil && *input.ExpectedResultID == prior.ID {
			resolved.ExpectedResultSeq = prior.Seq
		}
	}
	if resolved.CorrectsSeq <= 0 || (input.ExpectedResultID != nil && resolved.ExpectedResultSeq == 0) {
		return domain.ErrInvalidTransition
	}
	payload, err := json.Marshal(resolved)
	event.Payload = payload
	return err
}

func conclusionCard(event *domain.Event, row sessionRow) error {
	var p domain.ConclusionPayload
	if err := json.Unmarshal(event.Payload, &p); err != nil {
		return domain.ErrBadRequest
	}
	// An explicit target must survive replay unchanged. The reducer checks it
	// against the current proposal, and duplicateEvent checks the original payload.
	if p.CardSeq != 0 {
		return nil
	}
	// Older clients omit the target. Preserve the first decision on retry.
	for _, old := range row.Events {
		if old.ID == event.ID {
			var previous domain.ConclusionPayload
			if err := json.Unmarshal(old.Payload, &previous); err != nil {
				return err
			}
			p.CardSeq = previous.CardSeq
		}
	}
	if p.CardSeq == 0 && row.State.Awaiting != nil {
		p.CardSeq = row.State.Awaiting.CardSeq
	}
	payload, err := json.Marshal(p)
	event.Payload = payload
	return err
}

func duplicateEvent(ctx context.Context, tx pgx.Tx, row sessionRow, event domain.Event) (*domain.Event, error) {
	for _, old := range row.Events {
		if old.ID != event.ID {
			continue
		}
		var same bool
		err := tx.QueryRow(ctx, `SELECT kind=$2 AND actor_user_id=$3 AND payload=$4::jsonb
			AND client_created_at IS NOT DISTINCT FROM $5::timestamptz FROM session_events WHERE id=$1`,
			event.ID.String(), event.Kind, event.ActorUserID.String(), event.Payload, event.ClientCreatedAt).Scan(&same)
		if err != nil {
			return nil, err
		}
		if !same {
			return nil, domain.ErrIdempotencyMismatch
		}
		return &old, nil
	}
	return nil, nil
}

func techEventLease(ctx context.Context, tx pgx.Tx, row sessionRow, event domain.Event, user domain.UserID) (bool, error) {
	switch event.Kind {
	case domain.EventReading, domain.EventAnswer, domain.EventSkip, domain.EventCorrection,
		domain.EventConclusionRejected, domain.EventResumed:
		return true, nil
	case domain.EventFeedback:
		var p domain.FeedbackPayload
		if err := json.Unmarshal(event.Payload, &p); err != nil {
			return false, domain.ErrBadRequest
		}
		return p.RequestAlternative, nil
	case domain.EventPhoto:
		var p domain.PhotoPayload
		if err := json.Unmarshal(event.Payload, &p); err != nil {
			return false, domain.ErrBadRequest
		}
		// A proposed cause still leaves the visit open for documentation.
		// A photograph can never answer or implicitly accept a proposal.
		if row.Status != domain.SessionActive && (row.Status != domain.SessionConcluded || p.ForCardSeq != 0) {
			return false, domain.ErrInvalidTransition
		}
		if err := referenceUploads(ctx, tx, user, "photo", []domain.UploadKey{p.Key}); err != nil {
			return false, err
		}
		awaiting := row.State.Awaiting
		return awaiting != nil && awaiting.Kind == domain.StepInspect && awaiting.CardSeq == p.ForCardSeq, nil
	case domain.EventAudio:
		var p domain.AudioPayload
		if err := json.Unmarshal(event.Payload, &p); err != nil {
			return false, domain.ErrBadRequest
		}
		if row.Status != domain.SessionActive {
			return false, domain.ErrInvalidTransition
		}
		return false, referenceUploads(ctx, tx, user, "audio", []domain.UploadKey{p.Key})
	default:
		return false, nil
	}
}

func appendEvent(ctx context.Context, tx pgx.Tx, tenant domain.TenantID, row sessionRow, event domain.Event, takeLease bool) (SessionChange, error) {
	var result SessionChange
	event.Seq = row.nextSeq
	var user any
	if event.ActorUserID != nil {
		user = event.ActorUserID.String()
	}
	err := tx.QueryRow(ctx, `INSERT INTO session_events(id,tenant_id,session_id,seq,actor,actor_user_id,kind,payload,client_created_at)
	    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT(id) DO NOTHING RETURNING created_at`,
		event.ID.String(), tenant.String(), row.ID.String(), event.Seq, event.Actor, user, event.Kind, event.Payload, event.ClientCreatedAt).Scan(&event.CreatedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return result, domain.ErrIdempotencyMismatch
	}
	if err != nil {
		return result, err
	}
	result.Events = append(row.Events, event)
	result.State, err = domain.Reduce(result.Events)
	if err != nil {
		return result, err
	}
	if row.Status == domain.SessionClosed {
		result.State.Status, result.State.Awaiting = row.Status, nil
	}
	result.ID, result.JobID, result.CreatedAt = row.ID, row.JobID, row.CreatedAt
	result.EquipmentAtStart = row.EquipmentAtStart
	result.Status, result.StepCount = result.State.Status, result.State.StepNumber
	clearLease := event.Kind == domain.EventStepCard || event.Kind == domain.EventError || event.Kind == domain.EventAbandoned
	stateJSON, err := json.Marshal(result.State)
	if err != nil {
		return result, err
	}
	_, err = tx.Exec(ctx, `UPDATE sessions SET next_seq=$2,status=$3,state=$4,state_version=$5,
	    last_activity_at=CASE WHEN $6 THEN now() ELSE last_activity_at END,
	    pending_step_for_seq=CASE WHEN $7 THEN NULL ELSE pending_step_for_seq END,
	    pending_step_attempt=CASE WHEN $7 THEN NULL ELSE pending_step_attempt END,
	    pending_step_lease_until=CASE WHEN $7 THEN NULL ELSE pending_step_lease_until END WHERE id=$1`,
		row.ID.String(), event.Seq+1, result.Status, stateJSON, result.State.V, event.Actor == domain.ActorTech, clearLease)
	if err != nil {
		return result, err
	}
	if takeLease {
		result.Lease, err = newStepLease(ctx, tx, row.ID, event.Seq)
		if err != nil {
			return result, err
		}
	}
	result.Pending = result.Lease != nil || !clearLease && row.Pending
	result.Event, result.Created = &event, true
	switch event.Kind {
	case domain.EventStepCard:
		err = notifySession(ctx, tx, row.ID, "card", event.Seq)
	case domain.EventSupersededCard:
		err = notifySession(ctx, tx, row.ID, "superseded", event.Seq)
	case domain.EventError:
		err = notifySession(ctx, tx, row.ID, "error", event.Seq)
	case domain.EventAbandoned:
		err = notifySession(ctx, tx, row.ID, "refresh", event.Seq)
	}
	return result, err
}

func notifySession(ctx context.Context, tx pgx.Tx, id domain.SessionID, kind string, seq int64) error {
	_, err := tx.Exec(ctx, "SELECT pg_notify($1,json_build_object('type',$2::text,'seq',$3::bigint)::text)",
		"session_"+hex.EncodeToString(id[:]), kind, seq)
	return err
}

func newStepLease(ctx context.Context, tx pgx.Tx, id domain.SessionID, seq int64) (*domain.StepLease, error) {
	idV7, err := uuid.NewV7()
	if err != nil {
		return nil, err
	}
	result := &domain.StepLease{ForSeq: seq, AttemptID: domain.AttemptID(idV7)}
	err = tx.QueryRow(ctx, `UPDATE sessions SET pending_step_for_seq=$2,pending_step_attempt=$3,
		pending_step_lease_until=now()+interval '60 seconds' WHERE id=$1 RETURNING pending_step_lease_until`,
		id.String(), seq, idV7.String()).Scan(&result.Until)
	if err != nil {
		return nil, fmt.Errorf("assign generation lease: %w", err)
	}
	return result, nil
}
