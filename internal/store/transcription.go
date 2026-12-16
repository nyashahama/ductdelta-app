package store

import (
	"context"
	"encoding/json"
	"errors"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/nyashahama/ductdelta-app/internal/auth"
	"github.com/nyashahama/ductdelta-app/internal/domain"
)

func (s *Sessions) ClaimTranscript(ctx context.Context, p auth.Principal, id domain.SessionID, audio domain.Event) (domain.AttemptID, bool, error) {
	var attempt domain.AttemptID
	var complete bool
	err := WithTenantTx(ctx, s.pool, p.TenantID.String(), func(tx pgx.Tx) error {
		row, err := getSessionRow(ctx, tx, id, true)
		if err != nil {
			return err
		}
		if err := sessionAccess(p, row.owner, true); err != nil {
			return err
		}
		err = tx.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM session_events WHERE session_id=$1 AND kind='transcript' AND (payload->>'audio_seq')::bigint=$2)`, id.String(), audio.Seq).Scan(&complete)
		if err != nil || complete {
			return err
		}
		if row.Status != domain.SessionActive {
			return domain.ErrInvalidTransition
		}
		var raw string
		err = tx.QueryRow(ctx, `INSERT INTO transcription_claims(tenant_id,session_id,audio_event_id,attempt_id,expires_at)
  SELECT tenant_id,session_id,id,uuidv7(),now()+interval '60 seconds' FROM session_events WHERE session_id=$1 AND id=$2 AND kind='audio' AND actor_user_id=$3
  ON CONFLICT(audio_event_id) DO UPDATE SET attempt_id=excluded.attempt_id,expires_at=excluded.expires_at WHERE transcription_claims.expires_at<=now() RETURNING attempt_id::text`, id.String(), audio.ID.String(), p.UserID.String()).Scan(&raw)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil
		}
		if err != nil {
			return err
		}
		attempt, err = domain.ParseAttemptID(raw)
		return err
	})
	return attempt, complete, err
}
func (s *Sessions) ReleaseTranscript(ctx context.Context, tenant domain.TenantID, attempt domain.AttemptID) error {
	return WithTenantTx(ctx, s.pool, tenant.String(), func(tx pgx.Tx) error {
		_, err := tx.Exec(ctx, "DELETE FROM transcription_claims WHERE attempt_id=$1", attempt.String())
		return err
	})
}
func (s *Sessions) CompleteTranscript(ctx context.Context, p auth.Principal, id domain.SessionID, audio domain.Event, attempt domain.AttemptID, text string, confidence float64) (SessionChange, error) {
	var result SessionChange
	err := WithTenantTx(ctx, s.pool, p.TenantID.String(), func(tx pgx.Tx) error {
		row, err := getSessionRow(ctx, tx, id, true)
		if err != nil {
			return err
		}
		if err := sessionAccess(p, row.owner, true); err != nil {
			return err
		}
		tag, err := tx.Exec(ctx, `DELETE FROM transcription_claims WHERE attempt_id=$1 AND audio_event_id=$2 AND session_id=$3`, attempt.String(), audio.ID.String(), id.String())
		if err != nil {
			return err
		}
		if tag.RowsAffected() != 1 {
			return domain.ErrConflict
		}
		if row.Status != domain.SessionActive {
			return domain.ErrInvalidTransition
		}
		if err := row.load(ctx, tx); err != nil {
			return err
		}
		var clip domain.AudioPayload
		if err := json.Unmarshal(audio.Payload, &clip); err != nil {
			return err
		}
		payload, err := json.Marshal(domain.TranscriptPayload{PayloadVersion: domain.PayloadVersion{V: 1}, AudioSeq: audio.Seq, Text: text, Confidence: confidence, Provider: "deepgram"})
		if err != nil {
			return err
		}
		eventID, err := uuid.NewV7()
		if err != nil {
			return err
		}
		waiting := row.State.Awaiting
		matches := waiting != nil && (waiting.Kind == domain.StepAsk || waiting.Kind == domain.StepInspect) && waiting.CardSeq == clip.ForCardSeq && domain.UnsafeFrom(row.Events) == 0
		result, err = appendEvent(ctx, tx, p.TenantID, row, domain.Event{ID: domain.EventID(eventID), Kind: domain.EventTranscript, Actor: domain.ActorSystem, Payload: payload}, matches)
		return err
	})
	return result, err
}
