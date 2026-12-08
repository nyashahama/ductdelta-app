package store

import (
	"context"
	"errors"

	"github.com/jackc/pgx/v5"
	"github.com/nyashahama/ductdelta-app/internal/domain"
)

// ErrUploadUnverified identifies a slot that exists but needs byte-level validation.
var ErrUploadUnverified = errors.New("upload has not been verified")

func (s *LibraryStore) MarkMediaVerified(ctx context.Context, tenant domain.TenantID, user domain.UserID, key domain.UploadKey, kind string) error {
	return WithTenantTx(ctx, s.pool, tenant.String(), func(tx pgx.Tx) error {
		result, err := tx.Exec(ctx, `UPDATE uploads SET media_verified_at=COALESCE(media_verified_at,now())
			WHERE key=$1 AND uploaded_by=$2 AND kind=$3 AND purged_at IS NULL`, string(key), user.String(), kind)
		if err != nil {
			return err
		}
		if result.RowsAffected() != 1 {
			return domain.ErrNotFound
		}
		return nil
	})
}

func referenceUploads(ctx context.Context, tx pgx.Tx, user domain.UserID, kind string, keys []domain.UploadKey) error {
	for _, key := range keys {
		var matching, referenced bool
		err := tx.QueryRow(ctx, `WITH slot AS (
			SELECT key,media_verified_at FROM uploads
			WHERE key=$1 AND uploaded_by=$2 AND kind=$3 AND purged_at IS NULL FOR UPDATE
		), updated AS (
			UPDATE uploads u SET referenced_at=COALESCE(u.referenced_at,now())
			FROM slot WHERE u.key=slot.key AND slot.media_verified_at IS NOT NULL RETURNING u.key
		)
		SELECT EXISTS(SELECT FROM slot), EXISTS(SELECT FROM updated)`, string(key), user.String(), kind).Scan(&matching, &referenced)
		if err != nil {
			return err
		}
		if !matching {
			return domain.ErrNotFound
		}
		if !referenced {
			return ErrUploadUnverified
		}
	}
	return nil
}
