package store

import (
	"context"
	"errors"
	"fmt"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/store/db"
)

type TenantObjectPurger interface {
	DeleteTenantObjects(context.Context, domain.TenantID) error
}

// FinalizeTenantOffboarding checks and locks the owner record before removing
// objects. An object failure leaves the offboarding row for an operator retry.
func FinalizeTenantOffboarding(ctx context.Context, dsn string, tenant domain.TenantID, confirm string, objects TenantObjectPurger) error {
	if tenant.IsZero() || confirm == "" || objects == nil {
		return errors.New("tenant, confirmation and object storage are required")
	}
	pool, err := openOwnerPool(ctx, dsn)
	if err != nil {
		return err
	}
	defer pool.Close()
	var ready bool
	err = pgx.BeginFunc(ctx, pool, func(tx pgx.Tx) error {
		if err := checkOffboardingPurge(ctx, tx, tenant, confirm); err != nil {
			return err
		}
		// Commit pending requests and verified release evidence before any destructive
		// provider call. The evidence also covers retries after a partial purge.
		err := tx.QueryRow(ctx, offboardingOriginals+`
			SELECT coalesce(bool_and(request_source_archive(tenant_id,key)),true) FROM originals`,
			tenant.String()).Scan(&ready)
		if err != nil || !ready {
			return err
		}
		_, err = tx.Exec(ctx, offboardingOriginals+`
			UPDATE source_archives a SET released_at=now() FROM originals o
			WHERE (a.tenant_id,a.source_key)=(o.tenant_id,o.key) AND a.released_at IS NULL`, tenant.String())
		return err
	})
	if err != nil {
		return err
	}
	if !ready {
		return errors.New("originals are awaiting verified backup; run archive-originals, then retry offboard-tenant")
	}
	return pgx.BeginFunc(ctx, pool, func(tx pgx.Tx) error {
		if err := checkOffboardingPurge(ctx, tx, tenant, confirm); err != nil {
			return err
		}
		err := tx.QueryRow(ctx, offboardingOriginals+`
			SELECT NOT EXISTS (SELECT FROM originals o
				LEFT JOIN source_archives a ON (a.tenant_id,a.source_key)=(o.tenant_id,o.key)
				WHERE a.released_at IS NULL OR a.requested_at<=clock_timestamp()-interval '120 hours'
				   OR a.sha256 IS DISTINCT FROM o.sha256 OR a.bytes IS DISTINCT FROM o.bytes)`, tenant.String()).Scan(&ready)
		if err != nil {
			return err
		}
		if !ready {
			return errors.New("original archive release changed; retry offboard-tenant")
		}
		if err := removeTenantJobs(ctx, tx, tenant); err != nil {
			return err
		}
		if err := objects.DeleteTenantObjects(ctx, tenant); err != nil {
			return fmt.Errorf("remove tenant objects: %w", err)
		}
		_, err = tx.Exec(ctx, "SELECT public.delete_tenant($1)", tenant.String())
		return err
	})
}

const offboardingOriginals = `WITH acknowledged AS (
	SELECT key FROM uploads WHERE tenant_id=$1 AND kind IN ('manual','photo') AND referenced_at IS NOT NULL
	UNION SELECT blob_key FROM documents WHERE tenant_id=$1
	UNION SELECT nameplate_photo_key FROM assets WHERE tenant_id=$1 AND nameplate_photo_key IS NOT NULL
	UNION SELECT payload->>'key' FROM session_events WHERE tenant_id=$1 AND kind='photo'
	UNION SELECT jsonb_array_elements_text(CASE jsonb_typeof(payload->'photo_keys')
		WHEN 'array' THEN payload->'photo_keys' ELSE '[]'::jsonb END)
		FROM session_events WHERE tenant_id=$1 AND kind='symptom'
), originals AS (
	SELECT u.tenant_id,u.key,u.sha256,u.bytes FROM uploads u JOIN acknowledged USING (key)
	WHERE u.tenant_id=$1 AND u.purged_at IS NULL AND u.kind IN ('manual','photo')
)`

func checkOffboardingPurge(ctx context.Context, tx pgx.Tx, tenant domain.TenantID, confirm string) error {
	if err := lockManualBatchScheduling(ctx, tx, tenant); err != nil {
		return err
	}
	if err := lockOffboardingTenant(ctx, tx, tenant, confirm); err != nil {
		return err
	}
	var cleared bool
	err := tx.QueryRow(ctx, `SELECT EXISTS(SELECT FROM offboarding_receipts
		WHERE tenant_id=$1 AND (disposition='declined' OR (disposition='delivered'
		AND offboarding_archive_matches(tenant_id,export_id,archive_sha256))))`, tenant.String()).Scan(&cleared)
	if err != nil {
		return err
	}
	if !cleared {
		return errors.New("record final export delivery or the owner's documented decline before offboarding")
	}
	var recentSlots bool
	err = tx.QueryRow(ctx, `SELECT EXISTS(SELECT FROM uploads WHERE tenant_id=$1 AND created_at>now()-interval '10 minutes')`, tenant.String()).Scan(&recentSlots)
	if err != nil {
		return err
	}
	if recentSlots {
		return errors.New("wait for the tenant's signed upload URLs to expire before offboarding")
	}
	return nil
}

func lockOffboardingTenant(ctx context.Context, tx pgx.Tx, tenant domain.TenantID, confirm string) error {
	row, err := db.New(tx).AdminTenantLock(ctx, pgtype.UUID{Bytes: tenant, Valid: true})
	if err != nil {
		return libraryError(err)
	}
	if row.Name != confirm {
		return errors.New("confirmation must equal the tenant name")
	}
	if row.Status != "offboarding" {
		return errors.New("tenant must be marked offboarding first")
	}
	return nil
}

func removeTenantJobs(ctx context.Context, tx pgx.Tx, tenant domain.TenantID) error {
	// Lock every matching job before checking which ones are still running.
	// This closes the race with a worker claiming a queued job.
	rows, err := tx.Query(ctx, `SELECT j.id,j.state::text FROM river.river_job j
		WHERE j.args->>'tenant_id'=$1::text OR (j.kind='send_email' AND EXISTS(
			SELECT FROM users u WHERE u.tenant_id=$1::text::uuid AND u.email=(j.args->>'to')::citext
		)) ORDER BY j.id FOR UPDATE`, tenant.String())
	if err != nil {
		return err
	}
	ids, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (int64, error) {
		var id int64
		var state string
		err := row.Scan(&id, &state)
		if err == nil && state == "running" {
			err = errors.New("tenant background jobs must finish before offboarding")
		}
		return id, err
	})
	if err != nil || len(ids) == 0 {
		return err
	}
	_, err = tx.Exec(ctx, `DELETE FROM river.river_job WHERE id=ANY($1::bigint[])`, ids)
	return err
}
