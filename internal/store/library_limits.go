package store

import (
	"context"

	"github.com/jackc/pgx/v5"
	"github.com/nyashahama/ductdelta-app/internal/domain"
)

const (
	libraryDocumentLimit = 2_000
	libraryPageLimit     = 500_000
)

// All registered documents take a slot, including uploads waiting for a worker
// and failures retained so the lead can inspect, retry, or delete them.
func checkNewManualCapacity(ctx context.Context, tx pgx.Tx, tenant string) error {
	var docs, pages int64
	if err := tx.QueryRow(ctx, `SELECT count(*), COALESCE(sum(page_count),0)
		FROM documents WHERE tenant_id=$1`, tenant).Scan(&docs, &pages); err != nil {
		return err
	}
	if docs >= libraryDocumentLimit {
		return domain.ErrLibraryDocumentLimit
	}
	if pages >= libraryPageLimit {
		return domain.ErrLibraryPageLimit
	}
	return nil
}

// Only admitted PDFs have a page count. This includes their pending and failed pages.
func checkManualPageCapacity(ctx context.Context, tx pgx.Tx, tenant string, count int) error {
	var pages int64
	if err := tx.QueryRow(ctx, `SELECT COALESCE(sum(page_count),0) FROM documents WHERE tenant_id=$1`, tenant).Scan(&pages); err != nil {
		return err
	}
	if pages+int64(count) > libraryPageLimit {
		return domain.ErrLibraryPageLimit
	}
	return nil
}
