package store

import (
	"context"
	"errors"
	"fmt"
	"math"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/llm"
	"github.com/nyashahama/ductdelta-app/internal/observe"
)

type ModelBudget struct{ pool *pgxpool.Pool }

func (s *Sessions) ModelBudget() *ModelBudget      { return NewModelBudget(s.pool) }
func (r *OutcomeLabels) ModelBudget() *ModelBudget { return NewModelBudget(r.pool) }

func NewModelBudget(pool *pgxpool.Pool) *ModelBudget { return &ModelBudget{pool: pool} }

type CallReservation struct {
	ID       domain.AttemptID
	TenantID domain.TenantID
}

var ErrTenantStepLimit = errors.New("tenant diagnostic generation limit reached")

func modelTenantLock(ctx context.Context, tx pgx.Tx, tenant domain.TenantID) error {
	_, err := tx.Exec(ctx, "SELECT pg_advisory_xact_lock(hashtextextended('model_admission:'||$1,0))", tenant.String())
	return err
}

func (b *ModelBudget) Reserve(ctx context.Context, tenant domain.TenantID, session *domain.SessionID, purpose string, maximumUSD float64) (CallReservation, error) {
	var r CallReservation
	if maximumUSD <= 0 || math.IsNaN(maximumUSD) || math.IsInf(maximumUSD, 0) {
		return r, domain.ErrValidation
	}
	maximumUSD = math.Ceil(maximumUSD*1e6) / 1e6
	err := WithTenantTx(ctx, b.pool, tenant.String(), func(tx pgx.Tx) error {
		if err := modelTenantLock(ctx, tx, tenant); err != nil {
			return err
		}
		var dateStart time.Time
		var allowed bool
		err := tx.QueryRow(ctx, `SELECT date_trunc('day',now(),t.time_zone),
			COALESCE((SELECT sum(cost_usd) FROM llm_calls WHERE tenant_id=t.id AND created_at>=date_trunc('day',now(),t.time_zone)),0)
			+ COALESCE((SELECT sum(maximum_usd) FROM model_call_reservations WHERE tenant_id=t.id AND started_at>=date_trunc('day',now(),t.time_zone)),0)
			+ $1::numeric <= t.llm_daily_budget_usd*1.5
			FROM tenants t WHERE t.status='active'`, maximumUSD).Scan(&dateStart, &allowed)
		if errors.Is(err, pgx.ErrNoRows) || err == nil && !allowed {
			return ErrBrainBudget
		}
		if err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, "DELETE FROM model_call_reservations WHERE started_at<$1::timestamptz - interval '2 days'", dateStart); err != nil {
			return err
		}
		var sessionRaw any
		if session != nil {
			sessionRaw = session.String()
		}
		var id string
		err = tx.QueryRow(ctx, `INSERT INTO model_call_reservations(tenant_id,session_id,purpose,maximum_usd,started_at)
			VALUES($1,$2,$3,$4,now()) RETURNING id::text`, tenant.String(), sessionRaw, purpose, maximumUSD).Scan(&id)
		if err != nil {
			return err
		}
		r.ID, err = domain.ParseAttemptID(id)
		r.TenantID = tenant
		return err
	})
	return r, err
}

// Settle replaces a reservation with the provider's reported usage atomically.
// Calls that return no trustworthy usage leave their reservation in place.
func (b *ModelBudget) Settle(ctx context.Context, reservation CallReservation, usage llm.TurnUsage) (string, error) {
	if usage.Model == "" || usage.CostUSD < 0 || math.IsNaN(usage.CostUSD) || math.IsInf(usage.CostUSD, 0) {
		return "", domain.ErrValidation
	}
	cost := math.Ceil(usage.CostUSD*1e6) / 1e6
	var id, purpose string
	var overrun, warned bool
	err := WithTenantTx(ctx, b.pool, reservation.TenantID.String(), func(tx pgx.Tx) error {
		if err := modelTenantLock(ctx, tx, reservation.TenantID); err != nil {
			return err
		}
		err := tx.QueryRow(ctx, `WITH reservation AS (
			DELETE FROM model_call_reservations WHERE id=$1 RETURNING tenant_id,session_id,purpose,started_at,maximum_usd
			), inserted AS (
			INSERT INTO llm_calls(tenant_id,session_id,purpose,model,input_tokens,output_tokens,cache_read_tokens,
				cache_write_tokens,cost_usd,latency_ms,stop_reason,request_id,created_at)
			SELECT tenant_id,session_id,purpose,$2,$3,$4,$5,$6,$7,$8,$9,$10,started_at FROM reservation RETURNING id
			)
			SELECT inserted.id::text,reservation.purpose,reservation.maximum_usd < $7::numeric FROM inserted,reservation`,
			reservation.ID.String(), usage.Model, usage.InputTokens, usage.OutputTokens, usage.CacheReadTokens, usage.CacheWriteTokens,
			cost, usage.LatencyMS, usage.StopReason, usage.RequestID).Scan(&id, &purpose, &overrun)
		if errors.Is(err, pgx.ErrNoRows) {
			return domain.ErrConflict
		}
		if err != nil || cost == 0 {
			return err
		}
		warned, err = recordSpendWarning(ctx, tx, id)
		return err
	})
	if err == nil {
		if warned {
			observe.BudgetWarning()
		}
		observe.Model(purpose, usage.Model, usage.StopReason, cost)
	}
	if overrun && err == nil {
		return id, fmt.Errorf("%w: provider usage exceeded reserved amount", ErrBrainBudget)
	}
	return id, err
}

// The tenant admission lock serializes settlement and its daily warning. Attribute
// delayed provider responses to the local day in which the reservation began.
func recordSpendWarning(ctx context.Context, tx pgx.Tx, callID string) (bool, error) {
	tag, err := tx.Exec(ctx, `WITH period AS (
		SELECT t.id,t.time_zone,t.llm_daily_budget_usd AS budget,
		       (c.created_at AT TIME ZONE t.time_zone)::date AS day
		FROM tenants t JOIN llm_calls c ON c.tenant_id=t.id WHERE c.id=$1
	), usage AS (
		SELECT p.*, (SELECT sum(c.cost_usd) FROM llm_calls c WHERE c.tenant_id=p.id
		  AND c.created_at >= (p.day::timestamp AT TIME ZONE p.time_zone)
		  AND c.created_at < ((p.day+1)::timestamp AT TIME ZONE p.time_zone)) AS spent
		FROM period p
	)
	INSERT INTO audit_log(tenant_id,action,subject_type,subject_id,detail)
	SELECT u.id,'model_budget_alert','tenant',u.id,
	       jsonb_build_object('budget_day',u.day,'spent_usd',u.spent,'budget_usd',u.budget)
	FROM usage u WHERE u.spent >= u.budget*0.8 AND NOT EXISTS (
		SELECT FROM audit_log a WHERE a.tenant_id=u.id AND a.subject_type='tenant'
		 AND a.subject_id=u.id AND a.action='model_budget_alert' AND a.detail->>'budget_day'=u.day::text)`, callID)
	return tag.RowsAffected() == 1, err
}

func (s *Sessions) AdmitStep(ctx context.Context, tenant domain.TenantID, id domain.SessionID, lease domain.StepLease, limit int) error {
	if limit < 1 {
		return domain.ErrValidation
	}
	return WithTenantTx(ctx, s.pool, tenant.String(), func(tx pgx.Tx) error {
		if err := modelTenantLock(ctx, tx, tenant); err != nil {
			return err
		}
		row, err := getSessionRow(ctx, tx, id, false)
		if err != nil {
			return err
		}
		if !row.holds(lease) {
			return domain.ErrInvalidTransition
		}
		if _, err := tx.Exec(ctx, "DELETE FROM diagnostic_admissions WHERE expires_at<=now()"); err != nil {
			return err
		}
		var count int
		if err := tx.QueryRow(ctx, "SELECT count(*)::int FROM diagnostic_admissions").Scan(&count); err != nil {
			return err
		}
		if count >= limit {
			return ErrTenantStepLimit
		}
		tag, err := tx.Exec(ctx, `INSERT INTO diagnostic_admissions(tenant_id,session_id,attempt_id,expires_at)
			VALUES($1,$2,$3,clock_timestamp()+interval '135 seconds') ON CONFLICT DO NOTHING`,
			tenant.String(), id.String(), lease.AttemptID.String())
		if err != nil {
			return err
		}
		if tag.RowsAffected() != 1 {
			return ErrTenantStepLimit
		}
		return nil
	})
}

func (s *Sessions) LeaveStep(ctx context.Context, tenant domain.TenantID, id domain.SessionID, lease domain.StepLease) error {
	return WithTenantTx(ctx, s.pool, tenant.String(), func(tx pgx.Tx) error {
		_, err := tx.Exec(ctx, "DELETE FROM diagnostic_admissions WHERE session_id=$1 AND attempt_id=$2",
			id.String(), lease.AttemptID.String())
		return err
	})
}

func (s *Sessions) DelayStep(ctx context.Context, tenant domain.TenantID, id domain.SessionID, lease domain.StepLease) error {
	return WithTenantTx(ctx, s.pool, tenant.String(), func(tx pgx.Tx) error {
		_, err := tx.Exec(ctx, `UPDATE sessions SET pending_step_lease_until=least(pending_step_lease_until,now()+interval '5 seconds')
			WHERE id=$1 AND pending_step_attempt=$2 AND pending_step_for_seq=$3`, id.String(), lease.AttemptID.String(), lease.ForSeq)
		return err
	})
}
