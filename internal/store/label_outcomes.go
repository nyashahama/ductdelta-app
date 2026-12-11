package store

import (
	"context"
	"errors"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/llm"
)

type OutcomeLabels struct{ pool *pgxpool.Pool }

func NewOutcomeLabels(pool *pgxpool.Pool) *OutcomeLabels { return &OutcomeLabels{pool: pool} }

type OutcomeTarget struct {
	TenantID domain.TenantID
	ID       domain.FixRecordID
}
type CallbackClaim struct {
	FixRecordID   domain.FixRecordID
	LaterJobID    domain.JobID
	LaterOpenedAt time.Time
	AttemptID     domain.AttemptID
	Input         llm.CallbackInput
}

func (r *OutcomeLabels) Due(ctx context.Context, now time.Time) ([]OutcomeTarget, error) {
	rows, err := r.pool.Query(ctx, "SELECT tenant_id::text,fix_record_id::text FROM due_outcome_labels($1)", now)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var targets []OutcomeTarget
	for rows.Next() {
		var tenantRaw, fixRaw string
		if err := rows.Scan(&tenantRaw, &fixRaw); err != nil {
			return nil, err
		}
		tenant, err := domain.ParseTenantID(tenantRaw)
		if err != nil {
			return nil, err
		}
		id, err := domain.ParseFixRecordID(fixRaw)
		if err != nil {
			return nil, err
		}
		targets = append(targets, OutcomeTarget{TenantID: tenant, ID: id})
	}
	return targets, rows.Err()
}

// Compare dates directly because a tenant-local midnight can occur twice.
const callbackJobWindow = `
	j.asset_id=f.asset_id AND j.id<>f.job_id AND j.status<>'cancelled'
	AND j.opened_at>f.confirmed_at
	AND (j.opened_at AT TIME ZONE t.time_zone)::date <= (f.confirmed_at AT TIME ZONE t.time_zone)::date+90
`

func (r *OutcomeLabels) Claim(ctx context.Context, tenant domain.TenantID, id domain.FixRecordID, now time.Time) (*CallbackClaim, error) {
	var claim *CallbackClaim
	err := WithTenantTx(ctx, r.pool, tenant.String(), func(tx pgx.Tx) error {
		var ready bool
		err := tx.QueryRow(ctx, `SELECT (f.outcome_source IS NULL OR (f.outcome_source='labeller' AND COALESCE(f.outcome_recheck_at<=$2,false))) AND t.status='active'
				AND (f.confirmed_at AT TIME ZONE t.time_zone)::date <= ($2::timestamptz AT TIME ZONE t.time_zone)::date - 30
				FROM fix_records f JOIN tenants t ON t.id=f.tenant_id WHERE f.id=$1 FOR UPDATE OF f`,
			id.String(), now).Scan(&ready)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil
		}
		if err != nil || !ready {
			return err
		}
		// Acquire the job key lock required by the claim's foreign key without
		// waiting on a job edit that may need the fix lock held above.
		input := llm.CallbackInput{}
		var jobID string
		var openedAt time.Time
		err = tx.QueryRow(ctx, `SELECT j.id::text,j.opened_at,left(f.symptom,1000),left(f.root_cause,500),left(f.action,1000),
			left(coalesce(j.reported_fault,''),1000),floor(extract(epoch FROM (j.opened_at-f.confirmed_at))/86400)::integer
			FROM fix_records f JOIN tenants t ON t.id=f.tenant_id JOIN jobs j ON j.tenant_id=f.tenant_id
			WHERE f.id=$1 AND `+callbackJobWindow+`
			AND j.opened_at<=$2
			AND NOT EXISTS(SELECT 1 FROM callbacks c WHERE c.fix_record_id=f.id AND c.later_job_id=j.id)
			AND NOT EXISTS(SELECT 1 FROM callback_claims c WHERE c.fix_record_id=f.id AND c.later_job_id=j.id AND c.expires_at>$2)
			ORDER BY j.opened_at,j.id LIMIT 1 FOR KEY SHARE OF j SKIP LOCKED`, id.String(), now).
			Scan(&jobID, &openedAt, &input.OriginalSymptom, &input.OriginalCause, &input.OriginalAction, &input.LaterFault, &input.DaysAfter)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil
		}
		if err != nil {
			return err
		}
		later, err := domain.ParseJobID(jobID)
		if err != nil {
			return err
		}
		token, err := uuid.NewV7()
		if err != nil {
			return err
		}
		_, err = tx.Exec(ctx, `INSERT INTO callback_claims(tenant_id,fix_record_id,later_job_id,attempt_id,expires_at)
			VALUES($1,$2,$3,$4,$5::timestamptz+interval '5 minutes')
			ON CONFLICT(fix_record_id,later_job_id) DO UPDATE SET attempt_id=excluded.attempt_id,expires_at=excluded.expires_at`,
			tenant.String(), id.String(), jobID, token.String(), now)
		if err != nil {
			return err
		}
		claim = &CallbackClaim{FixRecordID: id, LaterJobID: later, LaterOpenedAt: openedAt, AttemptID: domain.AttemptID(token), Input: input}
		return nil
	})
	return claim, err
}

// Save fences a result by its claim and rechecks lead overrides under the fix lock.
func (r *OutcomeLabels) Save(ctx context.Context, tenant domain.TenantID, claim CallbackClaim, related bool, rationale string, at time.Time) error {
	return WithTenantTx(ctx, r.pool, tenant.String(), func(tx pgx.Tx) error {
		// Get the lock required by the callback foreign key before locking the
		// fix. Job edits invalidate claims under the fix lock in this order.
		if err := tx.QueryRow(ctx, "SELECT 1 FROM jobs WHERE id=$1 FOR KEY SHARE", claim.LaterJobID.String()).Scan(new(int)); err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				return nil
			}
			return err
		}
		var allowed bool
		err := tx.QueryRow(ctx, "SELECT outcome_source IS DISTINCT FROM 'lead' FROM fix_records WHERE id=$1 FOR UPDATE",
			claim.FixRecordID.String()).Scan(&allowed)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil
		}
		if err != nil {
			return err
		}
		tag, err := tx.Exec(ctx, `DELETE FROM callback_claims WHERE fix_record_id=$1 AND later_job_id=$2 AND attempt_id=$3 AND expires_at>$4`,
			claim.FixRecordID.String(), claim.LaterJobID.String(), claim.AttemptID.String(), at)
		if err != nil || tag.RowsAffected() != 1 || !allowed {
			return err
		}
		_, err = tx.Exec(ctx, `INSERT INTO callbacks (tenant_id,fix_record_id,later_job_id,days_after,related,rationale,decided_by)
			SELECT f.tenant_id,f.id,j.id,floor(extract(epoch FROM (j.opened_at-f.confirmed_at))/86400)::integer,
				$3,$4,'labeller'
			FROM fix_records f JOIN tenants t ON t.id=f.tenant_id JOIN jobs j ON j.id=$2 AND j.tenant_id=f.tenant_id
			WHERE f.id=$1 AND j.opened_at<=$5 AND `+callbackJobWindow+`
			  AND (j.opened_at,left(coalesce(j.reported_fault,''),1000),left(f.symptom,1000),left(f.root_cause,500),left(f.action,1000))
			    = ($6::timestamptz,$7::text,$8::text,$9::text,$10::text)
			ON CONFLICT(fix_record_id,later_job_id) DO NOTHING`, claim.FixRecordID.String(), claim.LaterJobID.String(), related, rationale, at,
			claim.LaterOpenedAt, claim.Input.LaterFault, claim.Input.OriginalSymptom, claim.Input.OriginalCause, claim.Input.OriginalAction)
		return err
	})
}

func (r *OutcomeLabels) Release(ctx context.Context, tenant domain.TenantID, claim CallbackClaim) error {
	return WithTenantTx(ctx, r.pool, tenant.String(), func(tx pgx.Tx) error {
		_, err := tx.Exec(ctx, "DELETE FROM callback_claims WHERE fix_record_id=$1 AND later_job_id=$2 AND attempt_id=$3",
			claim.FixRecordID.String(), claim.LaterJobID.String(), claim.AttemptID.String())
		return err
	})
}

// Finalize holds the fix row while choosing an outcome. Exhausted budgets or
// leased/incomplete pairs cannot turn missing classifications into held fixes.
func (r *OutcomeLabels) Finalize(ctx context.Context, tenant domain.TenantID, id domain.FixRecordID, now time.Time) (domain.Outcome, error) {
	var outcome domain.Outcome
	err := WithTenantTx(ctx, r.pool, tenant.String(), func(tx pgx.Tx) error {
		var eligible bool
		err := tx.QueryRow(ctx, `SELECT outcome,(outcome_source IS NULL OR
			(outcome_source='labeller' AND COALESCE(outcome_recheck_at<=$2,false)))
			FROM fix_records WHERE id=$1 FOR UPDATE`, id.String(), now).Scan(&outcome, &eligible)
		if errors.Is(err, pgx.ErrNoRows) {
			return domain.ErrNotFound
		}
		if err != nil || !eligible {
			return err
		}
		var callback, remaining, due90, activity, due30 bool
		err = tx.QueryRow(ctx, `SELECT
			EXISTS(SELECT 1 FROM callbacks c WHERE c.fix_record_id=f.id AND c.related),
			EXISTS(SELECT 1 FROM jobs j WHERE j.tenant_id=f.tenant_id AND j.opened_at<=$2 AND `+callbackJobWindow+`
			  AND NOT EXISTS(SELECT 1 FROM callbacks c WHERE c.fix_record_id=f.id AND c.later_job_id=j.id)),
			(f.confirmed_at AT TIME ZONE t.time_zone)::date <= ($2::timestamptz AT TIME ZONE t.time_zone)::date-90,
			EXISTS(SELECT 1 FROM callbacks c WHERE c.fix_record_id=f.id AND NOT c.related)
			OR EXISTS(SELECT 1 FROM jobs j WHERE j.tenant_id=f.tenant_id AND j.status<>'cancelled' AND j.opened_at<=$2
				AND (j.opened_at AT TIME ZONE t.time_zone)::date >= (f.confirmed_at AT TIME ZONE t.time_zone)::date+60)
			OR EXISTS(SELECT 1 FROM imports i WHERE i.tenant_id=f.tenant_id AND i.kind='jobs' AND i.mode='apply' AND i.status='done'
				AND i.finished_at<=$2 AND (i.finished_at AT TIME ZONE t.time_zone)::date >= (f.confirmed_at AT TIME ZONE t.time_zone)::date+60),
			t.status='active' AND (f.confirmed_at AT TIME ZONE t.time_zone)::date <= ($2::timestamptz AT TIME ZONE t.time_zone)::date-30
			FROM fix_records f JOIN tenants t ON t.id=f.tenant_id WHERE f.id=$1`, id.String(), now).
			Scan(&callback, &remaining, &due90, &activity, &due30)
		if err != nil || !due30 {
			return err
		}
		switch {
		case callback:
			outcome = domain.OutcomeCallback
		case remaining:
			// Let the app claim another pair while retaining the last published result.
			outcome = domain.OutcomePending
			return nil
		case due90 && activity:
			outcome = domain.OutcomeHeld
		case due90:
			outcome = domain.OutcomeUnknown
		default:
			outcome = domain.OutcomePending
		}
		// One due marker can represent several arrivals. Keep the first future
		// visit or coverage event after applying the evidence visible at now.
		_, err = tx.Exec(ctx, `UPDATE fix_records f SET outcome=$2,outcome_checked_at=$3,
			outcome_recheck_at=CASE WHEN $2 IN ('held','unknown') THEN LEAST(
			  (SELECT min(j.opened_at) FROM jobs j WHERE j.tenant_id=f.tenant_id AND j.opened_at>$3 AND `+callbackJobWindow+`),
			  (SELECT min(j.opened_at) FROM jobs j WHERE $2='unknown' AND j.tenant_id=f.tenant_id
			    AND j.status<>'cancelled' AND j.opened_at>$3),
			  (SELECT min(i.finished_at) FROM imports i WHERE $2='unknown' AND i.tenant_id=f.tenant_id
			    AND i.kind='jobs' AND i.mode='apply' AND i.status='done' AND i.finished_at>$3)
			) END,
			outcome_source=CASE WHEN $2='pending' THEN NULL ELSE 'labeller' END
			FROM tenants t WHERE f.id=$1 AND t.id=f.tenant_id`, id.String(), outcome, now)
		return err
	})
	return outcome, err
}
