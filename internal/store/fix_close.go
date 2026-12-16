package store

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/nyashahama/ductdelta-app/internal/auth"
	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/store/db"
)

func (f *Field) CloseFix(ctx context.Context, actor auth.Principal, input domain.FixClose, requestID string) (domain.ConfirmedFix, int, error) {
	var fix domain.ConfirmedFix
	var status int
	err := WithTenantTx(ctx, f.pool, actor.TenantID.String(), func(tx pgx.Tx) error {
		q := db.New(tx)
		target := pgUUID(input.JobID)
		var err error
		if !input.SessionID.IsZero() {
			target, err = q.FieldSessionJobID(ctx, pgUUID(input.SessionID))
			if err != nil {
				return fieldNotFound(err)
			}
		}
		job, err := q.GetFieldJob(ctx, target)
		if err != nil {
			return fieldNotFound(err)
		}
		if err := requireOwnJob(actor, job); err != nil {
			return err
		}
		fix, status, err = ReplayMutation(ctx, tx, actor, input.Key, "close_fix", input,
			func() (domain.ConfirmedFix, int, error) {
				job, err := q.LockFieldJob(ctx, target)
				if err != nil {
					return domain.ConfirmedFix{}, 0, fieldNotFound(err)
				}
				if err := requireOwnJob(actor, job); err != nil {
					return domain.ConfirmedFix{}, 0, err
				}
				return closeFixInTx(ctx, tx, q, actor, job, input, requestID)
			})
		return err
	})
	return fix, status, err
}

func requireOwnJob(actor auth.Principal, job db.Job) error {
	return auth.Require(actor, auth.UseOwnJobs, auth.Resource{
		TenantID: domain.TenantID(job.TenantID.Bytes), OwnerID: jobOwner(job),
	})
}

func closeFixInTx(ctx context.Context, tx pgx.Tx, q *db.Queries, actor auth.Principal, job db.Job, input domain.FixClose,
	requestID string) (domain.ConfirmedFix, int, error) {
	var none domain.ConfirmedFix
	// The phone can be offline between reviewing the equipment and replaying
	// the close. Check the technician's choice under the same lock as the fix.
	if expected := input.ExpectedAssetID; expected != nil && job.AssetID != pgUUID(*expected) {
		return none, 0, domain.ErrConflict
	}
	id := pgUUID(input.Fix.ID)
	sessionID := pgUUID(input.SessionID)
	fingerprint, err := fieldFingerprint(input.Fix)
	if err != nil {
		return none, 0, err
	}
	row, err := q.GetConfirmedFix(ctx, id)
	if err == nil {
		if row.JobID != job.ID || row.SessionID != sessionID || row.ConfirmedBy.Bytes != actor.UserID ||
			!bytes.Equal(row.CreateFingerprint, fingerprint) {
			return none, 0, domain.ErrIdempotencyMismatch
		}
		fix, err := readConfirmedFix(ctx, q, row)
		return fix, http.StatusOK, err
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return none, 0, err
	}

	// A lead can reopen the same job on the same unit. A waiting report
	// belongs to the work before that close. Check after recognizing retries.
	if expected := input.ExpectedFixCount; expected != nil {
		prior, err := q.FieldJobFixIDs(ctx, []pgtype.UUID{job.ID})
		if err != nil {
			return none, 0, err
		}
		if *expected < 0 || len(prior) < *expected {
			return none, 0, domain.ErrConflict
		}
		if len(prior) > *expected {
			return none, 0, repairConflict(ctx, q, job, prior[0].ID)
		}
	}

	at := time.Now().UTC()
	nextJob, diagnosis, err := closeJobAndDiagnosis(ctx, tx, q, job, input, at)
	if err != nil {
		return none, 0, err
	}
	symptom := resolvedFixSymptom(input.Fix.Symptom, diagnosis.State, job)
	if symptom == "" {
		return none, 0, &domain.ValidationError{Fields: []domain.FieldError{{Field: "symptom", Message: "Enter the reported symptom."}}}
	}
	causes, err := json.Marshal(append([]domain.Hypothesis{}, diagnosis.State.Hypotheses...))
	if err != nil {
		return none, 0, err
	}
	row, err = q.InsertConfirmedFix(ctx, db.InsertConfirmedFixParams{
		ID: id, TenantID: job.TenantID, JobID: job.ID, SessionID: sessionID, AssetID: job.AssetID,
		Symptom: symptom, FaultCodes: append([]string{}, input.Fix.FaultCodes...), RootCause: input.Fix.RootCause, Action: input.Fix.Action,
		Notes: fieldText(input.Fix.Notes), AcceptedBrainConclusion: input.Fix.AcceptedBrainConclusion, BrainTopCauses: causes,
		ServiceResult: pgtype.Text{String: string(input.Fix.ServiceResult), Valid: input.Fix.ServiceResult != ""},
		ConfirmedBy:   pgUUID(actor.UserID), ConfirmedAt: pgtype.Timestamptz{Time: at, Valid: true}, CreateFingerprint: fingerprint,
	})
	if errors.Is(err, pgx.ErrNoRows) {
		return none, 0, domain.ErrConflict
	}
	if err != nil {
		return none, 0, err
	}
	if err := putFixParts(ctx, q, row, input.Fix.PartsUsed); err != nil {
		return none, 0, err
	}
	if err := putFixRefrigerant(ctx, q, row, input.Fix.Refrigerant); err != nil {
		return none, 0, err
	}
	if _, err := q.SetJobStatus(ctx, db.SetJobStatusParams{
		ID: job.ID, Status: string(nextJob.Status), ClosedAt: pgtype.Timestamptz{Time: *nextJob.ClosedAt, Valid: true},
	}); err != nil {
		return none, 0, err
	}
	if sessionID.Valid {
		state, err := json.Marshal(diagnosis.State)
		if err != nil {
			return none, 0, err
		}
		if err := q.CloseFieldSession(ctx, db.CloseFieldSessionParams{ID: sessionID, State: state}); err != nil {
			return none, 0, err
		}
		if err := notifySession(ctx, tx, input.SessionID, "refresh", diagnosis.nextSeq-1); err != nil {
			return none, 0, err
		}
	}
	if err := recordIdentityAudit(ctx, tx, actor.TenantID, actor.UserID, "fix_confirmed", "fix_record", id, requestID,
		map[string]any{"job_id": domain.JobID(job.ID.Bytes), "session_id": fieldID[domain.SessionID](sessionID)}); err != nil {
		return none, 0, err
	}
	fix, err := readConfirmedFix(ctx, q, row)
	return fix, http.StatusCreated, err
}

// Called after checking the assignment under the job lock. FieldJobFixIDs
// orders the confirmed repairs newest first.
func repairConflict(ctx context.Context, q *db.Queries, job db.Job, id pgtype.UUID) error {
	row, err := q.GetConfirmedFix(ctx, id)
	if err != nil {
		return err
	}
	if row.JobID != job.ID || row.AssetID != job.AssetID {
		return domain.ErrConflict
	}
	return &domain.ConflictError{Current: domain.RepairConflict{
		JobID: domain.JobID(job.ID.Bytes), AssetID: domain.AssetID(row.AssetID.Bytes), Status: domain.JobStatus(job.Status),
		ConfirmedAt: row.ConfirmedAt.Time.UTC(), RootCause: row.RootCause, Action: row.Action,
	}}
}

func closeJobAndDiagnosis(ctx context.Context, tx pgx.Tx, q *db.Queries, job db.Job, input domain.FixClose,
	at time.Time) (domain.Job, sessionRow, error) {
	var diagnosis sessionRow
	if input.SessionID.IsZero() {
		status, err := q.LatestFieldSessionStatus(ctx, job.ID)
		if err != nil && !errors.Is(err, pgx.ErrNoRows) {
			return domain.Job{}, diagnosis, err
		}
		next, err := jobState(job).CloseWithoutSession(domain.SessionStatus(status), at)
		return next, diagnosis, err
	}
	diagnosis, err := getSessionRow(ctx, tx, input.SessionID, true)
	if err != nil {
		return domain.Job{}, diagnosis, err
	}
	if pgUUID(diagnosis.JobID) != job.ID {
		return domain.Job{}, diagnosis, domain.ErrNotFound
	}
	next, err := jobState(job).CloseWithSession(diagnosis.Status, at)
	if err != nil {
		return domain.Job{}, diagnosis, err
	}
	if err := diagnosis.load(ctx, tx); err != nil {
		return domain.Job{}, diagnosis, err
	}
	if input.Fix.AcceptedBrainConclusion && !domain.AcceptedFieldConclusion(diagnosis.State, diagnosis.Events) {
		return domain.Job{}, diagnosis, domain.ErrInvalidTransition
	}
	closing := domain.Session{State: diagnosis.State}
	closed, err := closing.Close()
	diagnosis.State = closed.State
	return next, diagnosis, err
}

func resolvedFixSymptom(symptom string, state domain.State, job db.Job) string {
	if symptom != "" {
		return symptom
	}
	if state.Symptom != nil && strings.TrimSpace(state.Symptom.Text) != "" {
		return strings.TrimSpace(state.Symptom.Text)
	}
	return strings.TrimSpace(job.ReportedFault.String)
}

func putFixParts(ctx context.Context, q *db.Queries, row db.FixRecord, parts []domain.FixPart) error {
	for _, part := range parts {
		if err := q.PutFixPart(ctx, db.PutFixPartParams{
			TenantID: row.TenantID, FixID: row.ID, PartNumber: part.PartNumber,
			Description: fieldText(part.Description), Quantity: part.Quantity,
		}); err != nil {
			return err
		}
	}
	return nil
}

func putFixRefrigerant(ctx context.Context, q *db.Queries, row db.FixRecord, refrigerant []domain.FixRefrigerant) error {
	for _, entry := range refrigerant {
		if err := q.PutFixRefrigerant(ctx, db.PutFixRefrigerantParams{
			TenantID: row.TenantID, FixID: row.ID, Refrigerant: entry.Refrigerant,
			RecoveredLb: entry.RecoveredLB, ChargedLb: entry.ChargedLB,
		}); err != nil {
			return err
		}
	}
	return nil
}
