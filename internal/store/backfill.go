package store

import (
	"context"
	"encoding/json"
	"fmt"
	"github.com/jackc/pgx/v5"
	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/riverqueue/river"
)

// BackfillEmbeddings visits each eligible page once per invocation. River's
// existing uniqueness rule also covers concurrent invocations and ingest.
func BackfillEmbeddings(ctx context.Context, dsn string, tenant *domain.TenantID, batch int) (int, error) {
	if batch < 1 || batch > 2000 {
		return 0, domain.ErrValidation
	}
	pool, err := openOwnerPool(ctx, dsn)
	if err != nil {
		return 0, err
	}
	defer pool.Close()
	q, err := NewJobClient(pool, &river.Config{})
	if err != nil {
		return 0, err
	}
	manuals := NewLibraryStore(pool, q)
	var owner any
	if tenant != nil {
		owner = tenant.String()
	}
	last := "00000000-0000-0000-0000-000000000000"
	total := 0
	for {
		seen := 0
		err = pgx.BeginFunc(ctx, pool, func(tx pgx.Tx) error {
			rows, err := tx.Query(ctx, `SELECT tenant_id::text,id::text FROM pages WHERE status='done' AND embedding IS NULL AND ($1::uuid IS NULL OR tenant_id=$1) AND id>$2 ORDER BY id LIMIT $3`, owner, last, batch)
			if err != nil {
				return err
			}
			var pages []domain.EmbedPage
			for rows.Next() {
				var page domain.EmbedPage
				if err := rows.Scan(&page.Tenant, &page.Page); err != nil {
					rows.Close()
					return err
				}
				pages = append(pages, page)
			}
			if err := rows.Err(); err != nil {
				return err
			}
			for _, page := range pages {
				if err := manuals.enqueue(ctx, tx, page); err != nil {
					return err
				}
				last = page.Page
			}
			seen = len(pages)
			return nil
		})
		if err != nil {
			return total, err
		}
		total += seen
		if seen < batch {
			return total, nil
		}
	}
}

func RebuildSessionStates(ctx context.Context, dsn string, target, batch int) (int, error) {
	if target != domain.StateVersion || batch < 1 || batch > 2000 {
		return 0, domain.ErrValidation
	}
	pool, err := openOwnerPool(ctx, dsn)
	if err != nil {
		return 0, err
	}
	defer pool.Close()
	total := 0
	for {
		seen := 0
		err = pgx.BeginFunc(ctx, pool, func(tx pgx.Tx) error {
			rows, err := tx.Query(ctx, "SELECT id::text FROM sessions WHERE state_version<$1 ORDER BY id LIMIT $2 FOR UPDATE", target, batch)
			if err != nil {
				return err
			}
			ids, err := pgx.CollectRows(rows, pgx.RowTo[string])
			if err != nil {
				return err
			}
			for _, raw := range ids {
				id, err := domain.ParseSessionID(raw)
				if err != nil {
					return err
				}
				row, err := getSessionRow(ctx, tx, id, true)
				if err != nil {
					return err
				}
				if err := row.load(ctx, tx); err != nil {
					return fmt.Errorf("rebuild session %s: %w", id, err)
				}
				b, err := json.Marshal(row.State)
				if err != nil {
					return err
				}
				if _, err := tx.Exec(ctx, "UPDATE sessions SET state=$1,state_version=$2 WHERE id=$3", b, target, raw); err != nil {
					return err
				}
			}
			seen = len(ids)
			return nil
		})
		if err != nil {
			return total, err
		}
		total += seen
		if seen < batch {
			return total, nil
		}
	}
}
