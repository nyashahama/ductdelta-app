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
	FixRecordID domain.FixRecordID
	LaterJobID  domain.JobID
	AttemptID   domain.AttemptID
	Input       llm.CallbackInput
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

const callbackJobWindow = `
	j.asset_id=f.asset_id AND j.id<>f.job_id AND j.status<>'cancelled'
	AND j.opened_at>f.confirmed_at
	AND (j.opened_at AT TIME ZONE t.time_zone)::date <= (f.confirmed_at AT TIME ZONE t.time_zone)::date + 90
	AND j.opened_at<=$2
`

func (r *OutcomeLabels) Claim(ctx context.Context, tenant domain.TenantID, id domain.FixRecordID, now time.Time) (*CallbackClaim, error) {
	var claim *CallbackClaim
	err := WithTenantTx(ctx, r.pool, tenant.String(), func(tx pgx.Tx) error {
		var ready bool
		err := tx.QueryRow(ctx, `SELECT f.outcome='pending' AND f.outcome_source IS NULL AND t.status='active'
				AND (f.confirmed_at AT TIME ZONE t.time_zone)::date <= ($2::timestamptz AT TIME ZONE t.time_zone)::date - 30
				FROM fix_records f JOIN tenants t ON t.id=f.tenant_id WHERE f.id=$1 FOR UPDATE OF f`,
			id.String(), now).Scan(&ready)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil
		}
		if err != nil || !ready {
			return err
		}
		input := llm.CallbackInput{}
		var jobID string
		err = tx.QueryRow(ctx, `SELECT j.id::text,left(f.symptom,1000),left(f.root_cause,500),left(f.action,1000),
			left(coalesce(j.reported_fault,''),1000),floor(extract(epoch FROM (j.opened_at-f.confirmed_at))/86400)::integer
			FROM fix_records f JOIN tenants t ON t.id=f.tenant_id JOIN jobs j ON j.tenant_id=f.tenant_id
			WHERE f.id=$1 AND `+callbackJobWindow+`
			AND NOT EXISTS(SELECT 1 FROM callbacks c WHERE c.fix_record_id=f.id AND c.later_job_id=j.id)
			AND NOT EXISTS(SELECT 1 FROM callback_claims c WHERE c.fix_record_id=f.id AND c.later_job_id=j.id AND c.expires_at>$2)
			ORDER BY j.opened_at,j.id LIMIT 1`, id.String(), now).
			Scan(&jobID, &input.OriginalSymptom, &input.OriginalCause, &input.OriginalAction, &input.LaterFault, &input.DaysAfter)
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
		claim = &CallbackClaim{FixRecordID: id, LaterJobID: later, AttemptID: domain.AttemptID(token), Input: input}
		return nil
	})
	return claim, err
}

// Save fences a result by its claim and rechecks lead overrides under the fix lock.
func (r *OutcomeLabels) Save(ctx context.Context, tenant domain.TenantID, claim CallbackClaim, related bool, rationale string) error {
	return WithTenantTx(ctx, r.pool, tenant.String(), func(tx pgx.Tx) error {
		var pending bool
		err := tx.QueryRow(ctx, "SELECT outcome='pending' AND outcome_source IS NULL FROM fix_records WHERE id=$1 FOR UPDATE",
			claim.FixRecordID.String()).Scan(&pending)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil
		}
		if err != nil {
			return err
		}
		tag, err := tx.Exec(ctx, `DELETE FROM callback_claims WHERE fix_record_id=$1 AND later_job_id=$2 AND attempt_id=$3`,
			claim.FixRecordID.String(), claim.LaterJobID.String(), claim.AttemptID.String())
		if err != nil || tag.RowsAffected() != 1 || !pending {
			return err
		}
		_, err = tx.Exec(ctx, `INSERT INTO callbacks (tenant_id,fix_record_id,later_job_id,days_after,related,rationale,decided_by)
			SELECT f.tenant_id,f.id,j.id,floor(extract(epoch FROM (j.opened_at-f.confirmed_at))/86400)::integer,
				$3,$4,'labeller'
			FROM fix_records f JOIN jobs j ON j.id=$2 AND j.asset_id=f.asset_id
			WHERE f.id=$1 AND j.status<>'cancelled' AND j.opened_at>f.confirmed_at
			ON CONFLICT(fix_record_id,later_job_id) DO NOTHING`, claim.FixRecordID.String(), claim.LaterJobID.String(), related, rationale)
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
		var source *string
		err := tx.QueryRow(ctx, "SELECT outcome,outcome_source FROM fix_records WHERE id=$1 FOR UPDATE", id.String()).Scan(&outcome, &source)
		if errors.Is(err, pgx.ErrNoRows) {
			return domain.ErrNotFound
		}
		if err != nil || outcome != domain.OutcomePending || source != nil {
			return err
		}
		var callback, remaining, due90, activity, due30 bool
		err = tx.QueryRow(ctx, `SELECT
			EXISTS(SELECT 1 FROM callbacks c WHERE c.fix_record_id=f.id AND c.related),
			EXISTS(SELECT 1 FROM jobs j WHERE j.tenant_id=f.tenant_id AND `+callbackJobWindow+`
			  AND NOT EXISTS(SELECT 1 FROM callbacks c WHERE c.fix_record_id=f.id AND c.later_job_id=j.id)),
			(f.confirmed_at AT TIME ZONE t.time_zone)::date <= ($2::timestamptz AT TIME ZONE t.time_zone)::date-90,
			EXISTS(SELECT 1 FROM jobs j WHERE j.tenant_id=f.tenant_id AND j.status<>'cancelled' AND j.opened_at<=$2
				AND (j.opened_at AT TIME ZONE t.time_zone)::date >= (f.confirmed_at AT TIME ZONE t.time_zone)::date+60),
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
			return nil // Eligible again if unclassified evidence remains.
		case due90 && activity:
			outcome = domain.OutcomeHeld
		case due90:
			outcome = domain.OutcomeUnknown
		}
		_, err = tx.Exec(ctx, `UPDATE fix_records SET outcome=$2,outcome_checked_at=$3,
			outcome_source=CASE WHEN $2='pending' THEN NULL ELSE 'labeller' END WHERE id=$1`, id.String(), outcome, now)
		return err
	})
	return outcome, err
}

func (r *OutcomeLabels) RecordCall(ctx context.Context, tenant domain.TenantID, u llm.TurnUsage) error {
	return WithTenantTx(ctx, r.pool, tenant.String(), func(tx pgx.Tx) error {
		_, err := tx.Exec(ctx, `INSERT INTO llm_calls(tenant_id,purpose,model,input_tokens,output_tokens,
		        cache_read_tokens,cache_write_tokens,cost_usd,latency_ms,stop_reason,request_id)
			VALUES($1,'label_outcome',$2,$3,$4,$5,$6,$7,$8,$9,$10)`, tenant.String(), u.Model,
			u.InputTokens, u.OutputTokens, u.CacheReadTokens, u.CacheWriteTokens, u.CostUSD, u.LatencyMS, u.StopReason, u.RequestID)
		return err
	})
}

func (r *OutcomeLabels) CheckBudget(ctx context.Context, tenant domain.TenantID) error {
	return NewSessions(r.pool).BrainBudget(ctx, tenant)
}
