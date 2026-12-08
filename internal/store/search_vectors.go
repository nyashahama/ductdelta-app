package store

import (
	"context"
	"fmt"

	"github.com/nyashahama/ductdelta-app/internal/domain"
)

// BackfillSearchVectors commits one sorted batch at a time. A locked page can be
// skipped until a later invocation. Search can rank it from the canonical vector.
func BackfillSearchVectors(ctx context.Context, dsn string, tenant *domain.TenantID, batch int) (int, error) {
	if batch < 1 || batch > 2000 {
		return 0, domain.ErrValidation
	}
	pool, err := openOwnerPool(ctx, dsn)
	if err != nil {
		return 0, err
	}
	defer pool.Close()
	var supported bool
	if err := pool.QueryRow(ctx, `SELECT EXISTS(SELECT FROM pg_catalog.pg_extension WHERE extname='vector' AND extversion='0.8.1')`).Scan(&supported); err != nil {
		return 0, err
	}
	if !supported {
		return 0, fmt.Errorf("%w: backfill requires pgvector 0.8.1", domain.ErrDegraded)
	}
	var scope any
	if tenant != nil {
		scope = tenant.String()
	}
	last := "00000000-0000-0000-0000-000000000000"
	total := 0
	for {
		var next *string
		var visited, inserted int
		// Lock canonical rows before casting. An in-progress writer is skipped;
		// a subsequent writer maintains the projection after this batch commits.
		err := pool.QueryRow(ctx, `WITH locked AS MATERIALIZED (
			SELECT p.tenant_id,p.id,p.embedding FROM public.pages p
			WHERE p.id>$2::uuid AND ($1::uuid IS NULL OR p.tenant_id=$1) AND p.embedding IS NOT NULL
			  AND NOT EXISTS (SELECT FROM public.page_search_vectors v WHERE v.tenant_id=p.tenant_id AND v.page_id=p.id)
			ORDER BY p.id LIMIT $3 FOR UPDATE OF p SKIP LOCKED
		), projected AS MATERIALIZED (
			SELECT tenant_id,id,public.search_halfvector(embedding) AS coarse FROM locked
		), inserted AS (
			INSERT INTO public.page_search_vectors (tenant_id,page_id,coarse)
			SELECT tenant_id,id,coarse FROM projected WHERE coarse IS NOT NULL
			ON CONFLICT (tenant_id,page_id) DO NOTHING RETURNING 1
		)
		SELECT (SELECT id::text FROM locked ORDER BY id DESC LIMIT 1),
		       (SELECT count(*) FROM locked), (SELECT count(*) FROM inserted)`, scope, last, batch).Scan(&next, &visited, &inserted)
		if err != nil {
			return total, err
		}
		total += inserted
		if visited < batch {
			return total, nil
		}
		last = *next
	}
}
