package store

import (
	"context"
	"crypto/sha256"
	"errors"

	"github.com/jackc/pgx/v5"
	"github.com/nyashahama/ductdelta-app/internal/domain"
)

// ErrUploadUnverified identifies a slot that exists but needs byte-level validation.
var ErrUploadUnverified = errors.New("upload has not been verified")

// UnverifiedUpload names the owned slot that prevented the write.
type UnverifiedUpload struct {
	Key  domain.UploadKey
	Kind string
}

func (u *UnverifiedUpload) Error() string { return ErrUploadUnverified.Error() }
func (u *UnverifiedUpload) Unwrap() error { return ErrUploadUnverified }

// ErrUploadDigestMismatch identifies bytes that differ from the upload's recorded digest.
var ErrUploadDigestMismatch = errors.New("upload digest mismatch")

// MarkMediaVerified records the digest of the validated source bytes. Row locking
// prevents an overlapping verification from replacing an already accepted digest.
func (s *LibraryStore) MarkMediaVerified(ctx context.Context, tenant domain.TenantID, user domain.UserID, key domain.UploadKey, kind string, digest [sha256.Size]byte) error {
	return WithTenantTx(ctx, s.pool, tenant.String(), func(tx pgx.Tx) error {
		var found, verified bool
		err := tx.QueryRow(ctx, `WITH slot AS (
            SELECT key,sha256 FROM uploads
            WHERE key=$1 AND uploaded_by=$2 AND kind=$3 AND purged_at IS NULL FOR UPDATE
        ), verified AS (
            UPDATE uploads u SET media_verified_at=COALESCE(u.media_verified_at,now()),
                sha256=COALESCE(u.sha256,$4)
            FROM slot WHERE u.key=slot.key AND (slot.sha256 IS NULL OR slot.sha256=$4) RETURNING u.key
        )
        SELECT EXISTS(SELECT FROM slot), EXISTS(SELECT FROM verified)`, string(key), user.String(), kind, digest[:]).Scan(&found, &verified)
		if err != nil {
			return err
		}
		if !found {
			return domain.ErrNotFound
		}
		if !verified {
			return ErrUploadDigestMismatch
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
			return domain.ErrUploadNotFound
		}
		if !referenced {
			return &UnverifiedUpload{Key: key, Kind: kind}
		}
	}
	return nil
}
