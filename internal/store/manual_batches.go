package store

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/llm"
)

var (
	ErrManualBatchPending = errors.New("manual batch request pending")
	ErrManualBatchFailed  = errors.New("manual batch request failed")
)

type ManualBatchCall struct {
	ID            string
	Group         string
	ProviderID    string
	ReservationID string
	ImageKey      string
	Status        string
	Prompt        llm.ManualBatchPrompt
	DispatchedAt  *time.Time
}

func (s *LibraryStore) SavePreparedBatchPage(ctx context.Context, page domain.ProcessPage, text string, write func(context.Context, string) error) error {
	return WithTenantTx(ctx, s.pool, page.Tenant, func(tx pgx.Tx) error {
		if err := lockProcessingDocument(ctx, tx, page.Document); err != nil {
			return err
		}
		key := domain.PageImageKey(page.Tenant, page.Document, page.Number)
		tag, err := tx.Exec(ctx, `UPDATE pages SET image_key=$4,text=$5 WHERE id=$1 AND document_id=$2
			AND ingest_generation=$3 AND status='pending' AND image_key IS NULL`, page.Page, page.Document, page.Generation, key, text)
		if err != nil || tag.RowsAffected() == 0 {
			return err
		}
		return write(ctx, key)
	})
}

func (s *LibraryStore) ManualBatchOutput(ctx context.Context, page domain.ProcessPage, prompt llm.ManualBatchPrompt) (string, error) {
	var output string
	err := WithTenantTx(ctx, s.pool, page.Tenant, func(tx pgx.Tx) error {
		var status string
		err := tx.QueryRow(ctx, `SELECT status,COALESCE(output,'') FROM manual_batch_calls
			WHERE page_id=$1 AND generation=$2 AND purpose=$3`, page.Page, page.Generation, prompt.Purpose).Scan(&status, &output)
		switch {
		case errors.Is(err, pgx.ErrNoRows):
			tag, err := tx.Exec(ctx, `INSERT INTO manual_batch_calls (tenant_id,document_id,page_id,generation,purpose,prompt)
				SELECT tenant_id,document_id,id,ingest_generation,$4,$5::jsonb FROM pages WHERE id=$1 AND document_id=$2
				AND ingest_generation=$3 AND status='pending' AND image_key IS NOT NULL
				ON CONFLICT (tenant_id,page_id,generation,purpose) DO NOTHING`, page.Page, page.Document, page.Generation, prompt.Purpose, prompt)
			if err != nil {
				return err
			}
			if tag.RowsAffected() == 0 {
				var pending bool
				err := tx.QueryRow(ctx, `SELECT EXISTS(SELECT FROM pages WHERE id=$1 AND document_id=$2
					AND ingest_generation=$3 AND status='pending')`, page.Page, page.Document, page.Generation).Scan(&pending)
				if err != nil {
					return err
				}
				if !pending {
					return domain.ErrNotFound
				}
			}
		case err != nil:
			return err
		case status == "ready":
			return nil
		case status == "failed":
			return ErrManualBatchFailed
		}
		// Commit a newly queued request before telling River to snooze.
		return nil
	})
	if err != nil {
		return "", err
	}
	if output == "" {
		return "", ErrManualBatchPending
	}
	return output, nil
}

func (s *LibraryStore) DueManualBatchTenants(ctx context.Context) ([]domain.TenantID, error) {
	rows, err := s.pool.Query(ctx, `SELECT id::text FROM due_manual_batch_tenants() id`)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (domain.TenantID, error) {
		var raw string
		if err := row.Scan(&raw); err != nil {
			return domain.TenantID{}, err
		}
		return domain.ParseTenantID(raw)
	})
}

func lockManualBatchScheduling(ctx context.Context, tx pgx.Tx, tenant domain.TenantID) error {
	return lockLibraryKey(ctx, tx, tenant.String(), "manual_batch", "schedule")
}

func (s *LibraryStore) EnqueueManualBatchTenant(ctx context.Context, tenant domain.TenantID) error {
	return WithTenantTx(ctx, s.pool, tenant.String(), func(tx pgx.Tx) error {
		if err := lockManualBatchScheduling(ctx, tx, tenant); err != nil {
			return err
		}
		active, err := manualBatchTenantActive(ctx, tx, tenant)
		if err != nil || !active {
			return err
		}
		return s.enqueue(ctx, tx, domain.ManualBatchTenantCycle{Tenant: tenant})
	})
}

func (s *LibraryStore) ManualBatchTenantActive(ctx context.Context, tenant domain.TenantID) (bool, error) {
	var active bool
	err := WithTenantTx(ctx, s.pool, tenant.String(), func(tx pgx.Tx) error {
		var err error
		active, err = manualBatchTenantActive(ctx, tx, tenant)
		return err
	})
	return active, err
}

func manualBatchTenantActive(ctx context.Context, tx pgx.Tx, tenant domain.TenantID) (bool, error) {
	var active bool
	err := tx.QueryRow(ctx, `SELECT EXISTS(SELECT FROM tenants WHERE id=$1 AND status='active')`, tenant.String()).Scan(&active)
	return active, err
}

func (s *LibraryStore) ClaimManualBatch(ctx context.Context, tenant domain.TenantID) ([]ManualBatchCall, error) {
	var calls []ManualBatchCall
	err := WithTenantTx(ctx, s.pool, tenant.String(), func(tx pgx.Tx) error {
		if err := lockLibraryKey(ctx, tx, tenant.String(), "manual_batch", "claim"); err != nil {
			return err
		}
		// Preparing batches have never called the provider and can be requeued.
		if _, err := tx.Exec(ctx, `UPDATE manual_batch_calls SET status='queued',batch_group=NULL,updated_at=now()
			WHERE status='preparing' AND updated_at<=now()-interval '60 seconds'`); err != nil {
			return err
		}
		rows, err := tx.Query(ctx, `WITH batch AS (SELECT uuidv7() AS id), ready AS (
			SELECT id FROM manual_batch_calls WHERE status='queued' AND queued_after<=now()
			 AND document_id=(SELECT document_id FROM manual_batch_calls WHERE status='queued' AND queued_after<=now()
			   ORDER BY queued_after, id LIMIT 1)
			ORDER BY queued_after,id LIMIT 8 FOR UPDATE SKIP LOCKED
		), claimed AS (
			UPDATE manual_batch_calls c SET status='preparing',batch_group=batch.id,updated_at=now()
			FROM batch WHERE c.id IN (SELECT id FROM ready) RETURNING c.*
		)
		SELECT c.id::text, c.batch_group::text, '', '', p.image_key, c.status, c.prompt, c.dispatched_at
		FROM claimed c JOIN pages p ON p.id=c.page_id ORDER BY c.id`)
		if err != nil {
			return err
		}
		calls, err = collectBatchCalls(rows)
		return err
	})
	return calls, err
}

func (s *LibraryStore) NextManualBatch(ctx context.Context, tenant domain.TenantID) ([]ManualBatchCall, error) {
	var calls []ManualBatchCall
	err := WithTenantTx(ctx, s.pool, tenant.String(), func(tx pgx.Tx) error {
		rows, err := tx.Query(ctx, `SELECT c.id::text,c.batch_group::text,coalesce(c.provider_id,''),
			coalesce(c.reservation_id::text,''),p.image_key,c.status,c.prompt,c.dispatched_at
			FROM manual_batch_calls c JOIN pages p ON p.id=c.page_id
			WHERE c.batch_group=(SELECT batch_group FROM manual_batch_calls
			 WHERE (status='submitted' AND updated_at<=now()-interval '10 seconds') OR
			    (status IN ('uncertain','submitting') AND updated_at<=now()-interval '60 seconds')
			 ORDER BY updated_at,id LIMIT 1)
			ORDER BY c.id`)
		if err != nil {
			return err
		}
		calls, err = collectBatchCalls(rows)
		return err
	})
	return calls, err
}

func collectBatchCalls(rows pgx.Rows) ([]ManualBatchCall, error) {
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (ManualBatchCall, error) {
		var call ManualBatchCall
		var prompt json.RawMessage
		err := row.Scan(&call.ID, &call.Group, &call.ProviderID, &call.ReservationID, &call.ImageKey, &call.Status, &prompt, &call.DispatchedAt)
		if err == nil {
			err = json.Unmarshal(prompt, &call.Prompt)
		}
		return call, err
	})
}

func (s *LibraryStore) StartManualBatchDispatch(ctx context.Context, tenant domain.TenantID, group string, reservations map[string]CallReservation, delayed []string) error {
	return WithTenantTx(ctx, s.pool, tenant.String(), func(tx pgx.Tx) error {
		for call, reservation := range reservations {
			result, err := tx.Exec(ctx, `UPDATE manual_batch_calls SET status='submitting',reservation_id=$3,dispatched_at=now(),updated_at=now()
				WHERE id=$1 AND batch_group=$2 AND status='preparing'`, call, group, reservation.ID.String())
			if err != nil {
				return err
			}
			if result.RowsAffected() != 1 {
				return domain.ErrConflict
			}
		}
		for _, call := range delayed {
			result, err := tx.Exec(ctx, `UPDATE manual_batch_calls SET status='queued',batch_group=NULL,queued_after=now()+interval '1 hour',updated_at=now()
				WHERE id=$1 AND batch_group=$2 AND status='preparing'`, call, group)
			if err != nil {
				return err
			}
			if result.RowsAffected() != 1 {
				return domain.ErrConflict
			}
		}
		return nil
	})
}

func (s *LibraryStore) AttachManualBatch(ctx context.Context, tenant domain.TenantID, group, providerID string) error {
	return WithTenantTx(ctx, s.pool, tenant.String(), func(tx pgx.Tx) error {
		_, err := tx.Exec(ctx, `UPDATE manual_batch_calls SET status='submitted',provider_id=$2,updated_at=now()
			WHERE batch_group=$1 AND status IN ('submitting','uncertain')`, group, providerID)
		return err
	})
}

func (s *LibraryStore) HoldUncertainManualBatch(ctx context.Context, tenant domain.TenantID, group string) error {
	return WithTenantTx(ctx, s.pool, tenant.String(), func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `WITH held AS (
			UPDATE manual_batch_calls SET status='uncertain',updated_at=now() WHERE batch_group=$1 AND status='submitting'
			RETURNING tenant_id,batch_group
		)
		INSERT INTO audit_log(tenant_id,action,subject_type,subject_id)
		SELECT DISTINCT tenant_id,'manual_batch_needs_reconciliation','manual_batch',batch_group FROM held`, group); err != nil {
			return err
		}
		_, err := tx.Exec(ctx, `UPDATE manual_batch_calls SET updated_at=now() WHERE batch_group=$1 AND status='uncertain'`, group)
		return err
	})
}

func (s *LibraryStore) TouchManualBatch(ctx context.Context, tenant domain.TenantID, group string) error {
	return WithTenantTx(ctx, s.pool, tenant.String(), func(tx pgx.Tx) error {
		_, err := tx.Exec(ctx, `UPDATE manual_batch_calls SET updated_at=now() WHERE batch_group=$1 AND status='submitted'`, group)
		return err
	})
}
func (s *LibraryStore) FailManualBatchPreparation(ctx context.Context, tenant domain.TenantID, group string) error {
	return WithTenantTx(ctx, s.pool, tenant.String(), func(tx pgx.Tx) error {
		_, err := tx.Exec(ctx, `UPDATE manual_batch_calls SET status='failed',failure='Batch images could not be prepared.',updated_at=now()
			WHERE batch_group=$1 AND status='preparing'`, group)
		return err
	})
}

func (s *LibraryStore) StoreManualBatchResult(ctx context.Context, tenant domain.TenantID, call ManualBatchCall, result llm.ManualBatchResult) error {
	if result.Usage != nil && call.ReservationID != "" {
		attempt, err := domain.ParseAttemptID(call.ReservationID)
		if err != nil {
			return err
		}
		_, err = NewModelBudget(s.pool).Settle(ctx, CallReservation{ID: attempt, TenantID: tenant}, *result.Usage)
		if errors.Is(err, domain.ErrConflict) {
			// The callback can restart after usage settled but before output committed.
			err = WithTenantTx(ctx, s.pool, tenant.String(), func(tx pgx.Tx) error {
				var recorded bool
				err := tx.QueryRow(ctx, `SELECT EXISTS(SELECT FROM llm_calls WHERE request_id=$1 AND purpose=$2)`,
					result.Usage.RequestID, call.Prompt.Purpose).Scan(&recorded)
				if err == nil && !recorded {
					return domain.ErrConflict
				}
				return err
			})
		}
		if err != nil && !errors.Is(err, ErrBrainBudget) {
			return err
		}
	}
	status := "ready"
	if result.Failure != "" || strings.TrimSpace(result.Output) == "" {
		status = "failed"
	}
	return WithTenantTx(ctx, s.pool, tenant.String(), func(tx pgx.Tx) error {
		// Definitive failed items are unbilled. Release the reservation with the terminal update.
		if result.Unbilled && call.ReservationID != "" {
			if err := modelTenantLock(ctx, tx, tenant); err != nil {
				return err
			}
			if _, err := tx.Exec(ctx, `DELETE FROM model_call_reservations WHERE id=$1`, call.ReservationID); err != nil {
				return err
			}
		}
		_, err := tx.Exec(ctx, `UPDATE manual_batch_calls SET status=$3,output=$4,failure=$5,updated_at=now()
			WHERE id=$1 AND batch_group=$2 AND status='submitted'`, call.ID, call.Group, status, result.Output, result.Failure)
		return err
	})
}

func (s *LibraryStore) ReleaseUnsentManualBatchReservations(ctx context.Context, tenant domain.TenantID, reservations map[string]CallReservation) error {
	if len(reservations) == 0 {
		return nil
	}
	ids := make([]string, 0, len(reservations))
	for _, r := range reservations {
		ids = append(ids, r.ID.String())
	}
	return WithTenantTx(ctx, s.pool, tenant.String(), func(tx pgx.Tx) error {
		if err := modelTenantLock(ctx, tx, tenant); err != nil {
			return err
		}
		_, err := tx.Exec(ctx, `DELETE FROM model_call_reservations WHERE id::text=ANY($1::text[])`, ids)
		return err
	})
}
