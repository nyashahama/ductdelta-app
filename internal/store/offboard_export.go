package store

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"regexp"

	"github.com/jackc/pgx/v5"
	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/riverqueue/river"
)

var offboardingRef = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$`)

// OffboardingDisposition records evidence of delivery or a verified decision to decline.
type OffboardingDisposition struct {
	Kind        string
	EvidenceRef string
	ExportID    domain.ExportID
	SHA256      string
}

type handoff struct {
	exportID    *string
	sha256      *string
	disposition *string
	evidence    *string
}

func openHandoff(ctx context.Context, tx pgx.Tx, tenant, request string) (handoff, error) {
	if !offboardingRef.MatchString(request) {
		return handoff{}, fmt.Errorf("%w: provide the signed request's opaque reference", domain.ErrValidation)
	}
	var h handoff
	var ref string
	err := tx.QueryRow(ctx, `SELECT request_ref,export_id::text,archive_sha256,disposition,evidence_ref
		FROM offboarding_receipts WHERE tenant_id=$1`, tenant).
		Scan(&ref, &h.exportID, &h.sha256, &h.disposition, &h.evidence)
	if err != nil {
		return h, libraryError(err)
	}
	if ref != request {
		return h, fmt.Errorf("%w: signed request reference differs", domain.ErrConflict)
	}
	return h, nil
}

func PrepareOffboardingExport(ctx context.Context, dsn string, tenant domain.TenantID, confirm, request string) (domain.ExportRecord, error) {
	var out domain.ExportRecord
	pool, err := openOwnerPool(ctx, dsn)
	if err != nil {
		return out, err
	}
	defer pool.Close()
	queue, err := NewJobClient(pool, &river.Config{})
	if err != nil {
		return out, err
	}
	raw := tenant.String()
	err = pgx.BeginFunc(ctx, pool, func(tx pgx.Tx) error {
		if err := lockOffboardingTenant(ctx, tx, tenant, confirm); err != nil {
			return err
		}
		h, err := openHandoff(ctx, tx, raw, request)
		if err != nil {
			return err
		}
		if h.disposition != nil {
			return fmt.Errorf("%w: final export handoff is already recorded", domain.ErrConflict)
		}
		if h.exportID != nil {
			out, err = exportRecord(tx.QueryRow(ctx, "SELECT "+exportCols+` FROM exports
				WHERE tenant_id=$1 AND id=$2 AND final_offboarding
				AND (status IN ('queued','running') OR (status='ready' AND archive_sha256 IS NOT NULL AND expires_at>clock_timestamp()))`, raw, *h.exportID))
			if !errors.Is(err, domain.ErrNotFound) {
				return err
			}
		}
		// Prevent already-queued background mutations from changing the
		// tenant's records after the final snapshot starts.
		if err := removeTenantJobs(ctx, tx, tenant); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `UPDATE exports SET status='failed',failure_reason='Tenant offboarding',finished_at=now()
			WHERE tenant_id=$1 AND NOT final_offboarding AND status IN ('queued','running')`, raw); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `UPDATE imports SET status='failed',failure_reason='Tenant offboarding',finished_at=now()
			WHERE tenant_id=$1 AND status IN ('queued','running')`, raw); err != nil {
			return err
		}
		out, err = exportRecord(tx.QueryRow(ctx, `INSERT INTO exports(id,tenant_id,requested_by,final_offboarding)
			SELECT uuidv7(),tenant_id,id,true FROM users WHERE tenant_id=$1 AND role='admin' AND active
			ORDER BY id LIMIT 1 RETURNING `+exportCols, raw))
		if errors.Is(err, domain.ErrNotFound) {
			return fmt.Errorf("%w: the tenant has no active administrator for the archive record", err)
		}
		if err != nil {
			return err
		}
		if _, err := queue.InsertTx(ctx, tx, domain.ExportJob{TenantID: tenant, ExportID: out.ID},
			&river.InsertOpts{Queue: "data", MaxAttempts: 3}); err != nil {
			return err
		}
		_, err = tx.Exec(ctx, `UPDATE offboarding_receipts SET export_id=$2,archive_sha256=NULL,downloaded_at=NULL
			WHERE tenant_id=$1`, raw, out.ID.String())
		return err
	})
	return out, err
}

func DownloadOffboardingExport(ctx context.Context, dsn string, tenant domain.TenantID, confirm, request string,
	export domain.ExportID, destination io.Writer, open func(context.Context, string) (io.ReadCloser, error),
) (string, error) {
	pool, err := openOwnerPool(ctx, dsn)
	if err != nil {
		return "", err
	}
	defer pool.Close()
	digest := ""
	err = pgx.BeginFunc(ctx, pool, func(tx pgx.Tx) error {
		if err := lockOffboardingTenant(ctx, tx, tenant, confirm); err != nil {
			return err
		}
		raw := tenant.String()
		h, err := openHandoff(ctx, tx, raw, request)
		if err != nil {
			return err
		}
		if h.disposition != nil || h.exportID == nil || *h.exportID != export.String() {
			return domain.ErrNotFound
		}
		var key string
		var published []byte
		err = tx.QueryRow(ctx, `SELECT archive_key,archive_sha256 FROM exports WHERE tenant_id=$1 AND id=$2 AND final_offboarding
			AND status='ready' AND expires_at>clock_timestamp() FOR SHARE`, raw, export.String()).Scan(&key, &published)
		if err != nil {
			return libraryError(err)
		}
		if len(published) != sha256.Size {
			return errors.New("this final export has no published checksum; prepare a fresh export")
		}
		if key != "t/"+raw+"/exports/"+export.String()+".tar.gz" {
			return errors.New("invalid final export archive key")
		}
		body, err := open(ctx, key)
		if err != nil {
			return err
		}
		hash := sha256.New()
		size, copyErr := io.Copy(io.MultiWriter(destination, hash), body)
		if err := errors.Join(copyErr, body.Close()); err != nil {
			return err
		}
		if size == 0 {
			return errors.New("final export archive was empty")
		}
		if !bytes.Equal(hash.Sum(nil), published) {
			return errors.New("downloaded final archive differs from its published SHA-256")
		}
		digest = hex.EncodeToString(published)
		_, err = tx.Exec(ctx, `UPDATE offboarding_receipts SET archive_sha256=$2,downloaded_at=now() WHERE tenant_id=$1`, raw, digest)
		return err
	})
	if err != nil {
		return "", err
	}
	return digest, nil
}

func RecordOffboardingDisposition(ctx context.Context, dsn string, tenant domain.TenantID, confirm, request string, receipt OffboardingDisposition) error {
	if !offboardingRef.MatchString(receipt.EvidenceRef) {
		return fmt.Errorf("%w: provide an opaque evidence reference", domain.ErrValidation)
	}
	switch receipt.Kind {
	case "declined":
		if !receipt.ExportID.IsZero() || receipt.SHA256 != "" {
			return domain.ErrValidation
		}
	case "delivered":
		if receipt.ExportID.IsZero() || len(receipt.SHA256) != 64 {
			return domain.ErrValidation
		}
	default:
		return domain.ErrValidation
	}
	pool, err := openOwnerPool(ctx, dsn)
	if err != nil {
		return err
	}
	defer pool.Close()
	return pgx.BeginFunc(ctx, pool, func(tx pgx.Tx) error {
		if err := lockOffboardingTenant(ctx, tx, tenant, confirm); err != nil {
			return err
		}
		raw := tenant.String()
		h, err := openHandoff(ctx, tx, raw, request)
		if err != nil {
			return err
		}
		if receipt.Kind == "delivered" {
			if h.exportID == nil || *h.exportID != receipt.ExportID.String() || h.sha256 == nil || *h.sha256 != receipt.SHA256 {
				return fmt.Errorf("%w: delivery requires the current archive ID and downloaded SHA-256", domain.ErrConflict)
			}
			var verified bool
			if err := tx.QueryRow(ctx, "SELECT offboarding_archive_matches($1,$2,$3)", raw, *h.exportID, *h.sha256).Scan(&verified); err != nil {
				return err
			}
			if !verified {
				return fmt.Errorf("%w: the final export no longer matches its receipt", domain.ErrConflict)
			}
		}
		if h.disposition != nil {
			if *h.disposition == receipt.Kind && h.evidence != nil && *h.evidence == receipt.EvidenceRef {
				return nil
			}
			return fmt.Errorf("%w: an offboarding disposition was already recorded", domain.ErrConflict)
		}
		_, err = tx.Exec(ctx, `UPDATE offboarding_receipts SET disposition=$2,evidence_ref=$3,recorded_at=now(),
			recorded_by=session_user WHERE tenant_id=$1`, raw, receipt.Kind, receipt.EvidenceRef)
		return err
	})
}
