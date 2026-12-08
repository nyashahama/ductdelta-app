package store

import (
	"context"
	"encoding/hex"
	"errors"

	"github.com/jackc/pgx/v5"
	"github.com/nyashahama/ductdelta-app/internal/auth"
	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/llm"
)

type SessionGeneration struct {
	StoredSession
	StartedBy  domain.UserID
	AssetID    domain.AssetID
	ModelID    *domain.EquipmentModelID
	Nameplate  string
	UnitSystem domain.UnitSystem
}

func (s *Sessions) Generation(ctx context.Context, tenant domain.TenantID, id domain.SessionID, lease domain.StepLease) (SessionGeneration, error) {
	var result SessionGeneration
	err := WithTenantTx(ctx, s.pool, tenant.String(), func(tx pgx.Tx) error {
		row, err := getSessionRow(ctx, tx, id, false)
		if err != nil {
			return err
		}
		if !row.holds(lease) {
			return domain.ErrInvalidTransition
		}
		if err := row.load(ctx, tx); err != nil {
			return err
		}
		result.StoredSession = row.StoredSession
		var asset, startedBy string
		var model *string
		err = tx.QueryRow(ctx, `SELECT a.id::text,a.equipment_model_id::text,
		    concat_ws(' ',a.manufacturer_text,a.model_text,a.refrigerant,a.voltage),t.unit_system,s.started_by::text
		    FROM jobs j JOIN assets a ON a.id=j.asset_id JOIN tenants t ON t.id=j.tenant_id
		    JOIN sessions s ON s.job_id=j.id WHERE j.id=$1 AND s.id=$2`,
			row.JobID.String(), id.String()).Scan(&asset, &model, &result.Nameplate, &result.UnitSystem, &startedBy)
		if errors.Is(err, pgx.ErrNoRows) {
			return domain.ErrNotFound
		}
		if err != nil {
			return err
		}
		result.StartedBy, err = domain.ParseUserID(startedBy)
		if err != nil {
			return err
		}
		result.AssetID, err = domain.ParseAssetID(asset)
		if err != nil {
			return err
		}
		if model != nil {
			modelID, err := domain.ParseEquipmentModelID(*model)
			if err != nil {
				return err
			}
			result.ModelID = &modelID
		}
		return nil
	})
	return result, err
}

// Replay returns durable stream events after the client's cursor.
func (s *Sessions) Replay(ctx context.Context, p auth.Principal, id domain.SessionID, after int64) ([]domain.Event, error) {
	var events []domain.Event
	if p.TenantID.IsZero() || p.UserID.IsZero() {
		return nil, domain.ErrUnauthenticated
	}
	err := WithTenantTx(ctx, s.pool, p.TenantID.String(), func(tx pgx.Tx) error {
		row, err := getSessionRow(ctx, tx, id, false)
		if err != nil {
			return err
		}
		if err := sessionAccess(p, row.owner, false); err != nil {
			return err
		}
		events, err = loadSessionEvents(ctx, tx, id, after)
		return err
	})
	return events, err
}

var ErrBrainBudget = errors.New("daily diagnostic spending limit reached")

func (s *Sessions) BrainBudget(ctx context.Context, tenant domain.TenantID) error {
	return WithTenantTx(ctx, s.pool, tenant.String(), func(tx pgx.Tx) error {
		var exhausted bool
		err := tx.QueryRow(ctx, `SELECT coalesce(sum(c.cost_usd),0)>=t.llm_daily_budget_usd*1.5
		    FROM tenants t LEFT JOIN llm_calls c ON c.tenant_id=t.id
		    AND c.created_at>=date_trunc('day',now(),t.time_zone) WHERE t.status='active'
		    GROUP BY t.id`).Scan(&exhausted)
		if errors.Is(err, pgx.ErrNoRows) {
			return domain.ErrNotFound
		}
		if err != nil {
			return err
		}
		if exhausted {
			return ErrBrainBudget
		}
		return nil
	})
}

func (s *Sessions) RecordBrainCall(ctx context.Context, tenant domain.TenantID, id domain.SessionID, u llm.TurnUsage) (string, error) {
	var callID string
	err := WithTenantTx(ctx, s.pool, tenant.String(), func(tx pgx.Tx) error {
		return tx.QueryRow(ctx, `INSERT INTO llm_calls (tenant_id,session_id,purpose,model,input_tokens,
			output_tokens,cache_read_tokens,cache_write_tokens,cost_usd,latency_ms,stop_reason,request_id)
			VALUES ($1,$2,'step',$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id::text`,
			tenant.String(), id.String(), u.Model, u.InputTokens, u.OutputTokens, u.CacheReadTokens,
			u.CacheWriteTokens, u.CostUSD, u.LatencyMS, u.StopReason, u.RequestID).Scan(&callID)
	})
	return callID, err
}

func (s *Sessions) StepProgress(ctx context.Context, id domain.SessionID, stage string) error {
	_, err := s.pool.Exec(ctx, "SELECT pg_notify($1,json_build_object('type','progress','stage',$2::text)::text)",
		"session_"+hex.EncodeToString(id[:]), stage)
	return err
}
