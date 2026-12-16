package store

import (
	"context"
	"errors"

	"github.com/jackc/pgx/v5"
	"github.com/nyashahama/ductdelta-app/internal/auth"
	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/store/db"
)

const pendingActions = `SELECT f.job_id,f.result,f.summary,f.next_action,f.update_by::text,f.owner_id,u.name,u.active,
 coalesce(j.external_ref,''),coalesce(s.name,''),coalesce(a.serial,''),
 f.update_by < (now() AT TIME ZONE t.time_zone)::date
 FROM job_follow_ups f JOIN tenants t ON t.id=f.tenant_id
 JOIN jobs j ON j.id=f.job_id JOIN users u ON u.id=f.owner_id
 LEFT JOIN assets a ON a.id=j.asset_id LEFT JOIN sites s ON s.id=a.site_id
 WHERE f.retired_at IS NULL AND j.status IN ('open','in_progress')`

func scanPending(row pgx.CollectableRow) (domain.FollowUp, error) {
	var p domain.FollowUp
	err := row.Scan(&p.JobID, &p.Result, &p.Summary, &p.NextAction, &p.UpdateBy, &p.OwnerID, &p.OwnerName,
		&p.OwnerActive, &p.Reference, &p.Site, &p.Serial, &p.Overdue)
	return p, err
}

func (f *Field) PendingFollowUps(ctx context.Context, actor auth.Principal, offset int) ([]domain.FollowUp, error) {
	var list []domain.FollowUp
	err := WithTenantTx(ctx, f.pool, actor.TenantID.String(), func(tx pgx.Tx) error {
		if err := auth.Require(actor, auth.ViewTenantJobs, auth.Resource{TenantID: actor.TenantID}); err != nil {
			return err
		}
		rows, err := tx.Query(ctx, pendingActions+" ORDER BY f.update_by,f.job_id LIMIT 51 OFFSET $1", offset)
		if err != nil {
			return err
		}
		list, err = pgx.CollectRows(rows, scanPending)
		return err
	})
	return list, err
}

func canFollowUp(actor auth.Principal, job db.Job) error {
	if !job.AssignedTo.Valid || (actor.Role == auth.Tech && job.AssignedTo != pgUUID(actor.UserID)) {
		return domain.ErrNotFound
	}
	if job.Status != "open" && job.Status != "in_progress" {
		return domain.ErrInvalidTransition
	}
	return nil
}

func (f *Field) FollowUp(ctx context.Context, actor auth.Principal, id domain.JobID) (domain.FollowUpState, error) {
	var state domain.FollowUpState
	err := WithTenantTx(ctx, f.pool, actor.TenantID.String(), func(tx pgx.Tx) error {
		job, err := db.New(tx).LockFieldJob(ctx, pgUUID(id))
		if err := authorizeJobMutation(actor, job, auth.UseOwnJobs, err); err != nil {
			return err
		}
		if err := canFollowUp(actor, job); err != nil {
			return err
		}
		state.Job = fieldJob(job)
		rows, err := tx.Query(ctx, pendingActions+" AND f.job_id=$1", job.ID)
		if err != nil {
			return err
		}
		pending, err := pgx.CollectOneRow(rows, scanPending)
		if err == nil {
			state.Pending = &pending
		} else if !errors.Is(err, pgx.ErrNoRows) {
			return err
		}
		rows, err = tx.Query(ctx, `SELECT id,name FROM users WHERE active AND ($1 OR id=$2 OR role IN ('admin','lead')) ORDER BY name,id`, actor.Role != auth.Tech, pgUUID(actor.UserID))
		if err != nil {
			return err
		}
		state.Owners, err = pgx.CollectRows(rows, pgx.RowToStructByPos[domain.FollowUpOwner])
		return err
	})
	return state, err
}

func (f *Field) SaveFollowUp(ctx context.Context, actor auth.Principal, action domain.JobAction, input domain.FollowUpInput, requestID string) (domain.JobRecord, error) {
	request := struct {
		Action domain.JobAction
		Input  domain.FollowUpInput
	}{action, input}
	return f.mutateJob(ctx, actor, action, "save_follow_up", request, auth.UseOwnJobs, func(tx pgx.Tx, q *db.Queries, job db.Job) (db.Job, error) {
		if err := canFollowUp(actor, job); err != nil {
			return job, err
		}
		var allowed bool
		err := tx.QueryRow(ctx, `SELECT $2::text::date >= (now() AT TIME ZONE t.time_zone)::date
 FROM users u JOIN tenants t ON t.id=u.tenant_id
 WHERE u.id=$1 AND u.active AND ($3 OR u.id=$4 OR u.role IN ('lead','admin')) FOR SHARE OF u`,
			pgUUID(input.OwnerID), input.UpdateBy, actor.Role != auth.Tech, pgUUID(actor.UserID)).Scan(&allowed)
		if errors.Is(err, pgx.ErrNoRows) {
			return job, &domain.ValidationError{Fields: []domain.FieldError{{Field: "owner_id", Message: "Choose an active owner."}}}
		}
		if err != nil {
			return job, err
		}
		if !allowed {
			return job, &domain.ValidationError{Fields: []domain.FieldError{{Field: "update_by", Message: "Choose today or a later date in company time."}}}
		}
		if _, err = tx.Exec(ctx, "UPDATE job_follow_ups SET retired_at=now() WHERE job_id=$1 AND retired_at IS NULL", job.ID); err != nil {
			return job, err
		}
		updated, err := q.PatchFieldJob(ctx, db.PatchFieldJobParams{ID: job.ID})
		if err != nil {
			return job, err
		}
		_, err = tx.Exec(ctx, `INSERT INTO job_follow_ups(tenant_id,job_id,job_version,result,summary,next_action,owner_id,update_by,recorded_by)
 VALUES($1,$2,$3,$4,$5,$6,$7,$8::text::date,$9)`, job.TenantID, job.ID, updated.Version, input.Result, input.Summary, input.NextAction, pgUUID(input.OwnerID), input.UpdateBy, pgUUID(actor.UserID))
		if err != nil {
			return job, err
		}
		return updated, recordIdentityAudit(ctx, tx, actor.TenantID, actor.UserID, "follow_up_saved", "job", job.ID, requestID, map[string]any{"version": updated.Version, "result": input.Result, "owner_id": input.OwnerID, "update_by": input.UpdateBy})
	})
}
