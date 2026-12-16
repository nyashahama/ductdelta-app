package store

import (
	"context"
	"errors"
	"net/http"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/nyashahama/ductdelta-app/internal/auth"
	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/store/db"
)

type jobMutation func(pgx.Tx, *db.Queries, db.Job) (db.Job, error)

func (f *Field) UpdateJob(ctx context.Context, actor auth.Principal, input domain.JobUpdate) (domain.JobRecord, error) {
	return f.mutateJob(ctx, actor, input.JobAction, "patch_job", input, auth.UseOwnJobs,
		func(_ pgx.Tx, q *db.Queries, current db.Job) (db.Job, error) {
			if current.Status != string(domain.JobOpen) && current.Status != string(domain.JobInProgress) {
				return current, domain.ErrInvalidTransition
			}
			if input.AssignedTo != nil && nullableFieldID(input.AssignedTo) != current.AssignedTo {
				if current.Status != string(domain.JobOpen) {
					return current, domain.ErrInvalidTransition
				}
				count, err := q.CountJobSessions(ctx, current.ID)
				if err != nil {
					return current, err
				}
				if count != 0 {
					return current, domain.ErrInvalidTransition
				}
				if err := checkEquipmentChange(ctx, q, current.ID); err != nil {
					return current, err
				}
			}
			asset := nullableFieldID(input.AssetID)
			if asset.Valid && asset != current.AssetID {
				if err := checkEquipmentChange(ctx, q, current.ID); err != nil {
					return current, err
				}
			}
			if err := checkJobLinks(ctx, q, input.AssetID, input.AssignedTo); err != nil {
				return current, err
			}
			return q.PatchFieldJob(ctx, db.PatchFieldJobParams{
				ID: current.ID, AssetID: asset, Assignee: nullableFieldID(input.AssignedTo), ReportedFault: fieldText(input.ReportedFault),
			})
		})
}

// Called with the job locked, including against concurrent starts and close-outs.
func checkEquipmentChange(ctx context.Context, q *db.Queries, job pgtype.UUID) error {
	locked, err := q.JobEquipmentLocked(ctx, job)
	if err != nil {
		return err
	}
	if locked {
		return domain.ErrInvalidTransition
	}
	return nil
}

func (f *Field) CancelJob(ctx context.Context, actor auth.Principal, input domain.JobAction, requestID string) (domain.JobRecord, error) {
	return f.mutateJob(ctx, actor, input, "cancel_job", input, auth.ManageOwnJobAndDevices,
		func(tx pgx.Tx, q *db.Queries, current db.Job) (db.Job, error) {
			count, err := q.CountJobSessions(ctx, current.ID)
			if err != nil {
				return current, err
			}
			var total int
			if count > 0 {
				total = 1
			}
			next, err := jobState(current).Cancel(total, time.Now().UTC())
			if err != nil {
				return current, err
			}
			return storeJobTransition(ctx, tx, actor, q, current, next, "job_cancelled", requestID, nil)
		})
}

func (f *Field) ReopenJob(ctx context.Context, actor auth.Principal, input domain.JobAction, reason, requestID string) (domain.JobRecord, error) {
	replayInput := struct {
		domain.JobAction
		Reason string
	}{input, reason}
	return f.mutateJob(ctx, actor, input, "reopen_job", replayInput, auth.ReviewFixesAndReopenJobs,
		func(tx pgx.Tx, q *db.Queries, current db.Job) (db.Job, error) {
			next, err := jobState(current).Reopen(reason)
			if err != nil {
				return current, err
			}
			kind, err := input.Reopening()
			if err != nil {
				return current, err
			}
			detail := map[string]any{"reason": reason, "kind": kind}
			if kind == domain.ReopenSameFault {
				var id, previous string
				err := tx.QueryRow(ctx, `WITH latest AS (
					SELECT id,tenant_id,confirmed_at,outcome FROM fix_records
					WHERE job_id=$1 ORDER BY confirmed_at DESC,id DESC LIMIT 1 FOR UPDATE
				)
				UPDATE fix_records f SET outcome='callback',outcome_source='lead',outcome_checked_at=now(),
					outcome_recheck_at=NULL,editable_until=least(f.editable_until,now())
				FROM latest l JOIN tenants t ON t.id=l.tenant_id
				WHERE f.id=l.id AND l.confirmed_at<=now()
					AND (now() AT TIME ZONE t.time_zone)::date <= (l.confirmed_at AT TIME ZONE t.time_zone)::date+90
				RETURNING f.id::text,l.outcome`, current.ID).Scan(&id, &previous)
				if errors.Is(err, pgx.ErrNoRows) {
					return current, &domain.ValidationError{Fields: []domain.FieldError{{
						Field: "same_fault", Message: "A callback requires a confirmed repair within the last 90 days.",
					}}}
				}
				if err != nil {
					return current, err
				}
				detail["callback_fix_id"], detail["previous_outcome"] = id, previous
			}
			if _, err := tx.Exec(ctx, `INSERT INTO job_reopenings
				(tenant_id,job_id,closed_version,actor_id,kind,reason,asset_id,fix_record_id)
				VALUES($1,$2,$3,$4,$5,$6,$7,
					(SELECT id FROM fix_records WHERE job_id=$2 ORDER BY confirmed_at DESC,id DESC LIMIT 1))`,
				current.TenantID, current.ID, current.Version, pgUUID(actor.UserID), kind, reason, current.AssetID); err != nil {
				return current, err
			}
			return storeJobTransition(ctx, tx, actor, q, current, next, "job_reopened", requestID, detail)
		})
}

func (f *Field) mutateJob(ctx context.Context, actor auth.Principal, input domain.JobAction, operation string,
	request any, allowed auth.Action, apply jobMutation) (domain.JobRecord, error) {
	var result domain.JobRecord
	err := WithTenantTx(ctx, f.pool, actor.TenantID.String(), func(tx pgx.Tx) error {
		q := db.New(tx)
		id := pgUUID(input.ID)
		row, err := q.GetFieldJob(ctx, id)
		if err := authorizeJobMutation(actor, row, allowed, err); err != nil {
			return err
		}
		result, _, err = ReplayMutation(ctx, tx, actor, input.Key, operation, request, func() (domain.JobRecord, int, error) {
			current, err := q.LockFieldJob(ctx, id)
			if err := authorizeJobMutation(actor, current, allowed, err); err != nil {
				return domain.JobRecord{}, 0, err
			}
			if int(current.Version) != input.Version {
				return domain.JobRecord{}, 0, &domain.VersionMismatchError{Current: fieldJob(current)}
			}
			updated, err := apply(tx, q, current)
			return fieldJob(updated), http.StatusOK, err
		})
		return err
	})
	return result, err
}

func authorizeJobMutation(actor auth.Principal, row db.Job, action auth.Action, err error) error {
	if errors.Is(err, pgx.ErrNoRows) {
		return domain.ErrNotFound
	}
	if err != nil {
		return err
	}
	if action == auth.UseOwnJobs {
		return requireJobAccess(actor, row)
	}
	return auth.Require(actor, action, auth.Resource{TenantID: domain.TenantID(row.TenantID.Bytes), OwnerID: jobOwner(row)})
}

func jobState(row db.Job) domain.Job {
	return domain.Job{Status: domain.JobStatus(row.Status), AssetID: fieldID[domain.AssetID](row.AssetID), ClosedAt: nullableFieldTime(row.ClosedAt)}
}

func storeJobTransition(ctx context.Context, tx pgx.Tx, actor auth.Principal, q *db.Queries, current db.Job,
	next domain.Job, action, requestID string, detail map[string]any) (db.Job, error) {
	var closedAt pgtype.Timestamptz
	if next.ClosedAt != nil {
		closedAt = pgtype.Timestamptz{Time: *next.ClosedAt, Valid: true}
	}
	updated, err := q.SetJobStatus(ctx, db.SetJobStatusParams{ID: current.ID, Status: string(next.Status), ClosedAt: closedAt})
	if err != nil {
		return current, err
	}
	return updated, recordIdentityAudit(ctx, tx, actor.TenantID, actor.UserID, action, "job", current.ID, requestID, detail)
}

func (f *Field) ConfirmAssetForJob(ctx context.Context, actor auth.Principal, action domain.JobAction, input domain.AssetInput) (domain.JobRecord, error) {
	request := struct {
		Job   domain.JobAction
		Asset domain.AssetInput
	}{action, input}
	return f.mutateJob(ctx, actor, action, "confirm_job_asset", request, auth.UseOwnJobs,
		func(tx pgx.Tx, q *db.Queries, current db.Job) (db.Job, error) {
			if current.Status != string(domain.JobOpen) && current.Status != string(domain.JobInProgress) {
				return current, domain.ErrInvalidTransition
			}
			if current.AssetID != pgUUID(input.ID) {
				if err := checkEquipmentChange(ctx, q, current.ID); err != nil {
					return current, err
				}
			}
			asset, _, err := createFieldAsset(ctx, tx, q, actor, input)
			if err != nil {
				return current, err
			}
			return q.PatchFieldJob(ctx, db.PatchFieldJobParams{ID: current.ID, AssetID: pgUUID(asset.ID)})
		})
}
