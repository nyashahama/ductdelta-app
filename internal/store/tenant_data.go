package store

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/nyashahama/ductdelta-app/internal/auth"
	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/riverqueue/river"
)

type TenantData struct {
	pool  *pgxpool.Pool
	queue LibraryQueue
}

func NewTenantData(pool *pgxpool.Pool, queue LibraryQueue) *TenantData {
	return &TenantData{pool: pool, queue: queue}
}

var errImportPreviewRequired = fmt.Errorf("%w: run a new dry run before applying this CSV", domain.ErrConflict)

const importCols = `id::text,kind,file_key,mode,status,rows_total,rows_created,rows_updated,rows_rejected,error_report_key,failure_reason,
 rows_without_serial, missing_serial_rows`
const exportCols = `id::text,status,archive_key,failure_reason,created_at,finished_at,expires_at,encode(archive_sha256,'hex')`

func importRecord(row pgx.Row) (domain.ImportRecord, error) {
	var out domain.ImportRecord
	var id, file string
	err := row.Scan(&id, &out.Kind, &file, &out.Mode, &out.Status, &out.RowsTotal, &out.RowsCreated, &out.RowsUpdated,
		&out.RowsRejected, &out.ErrorReportKey, &out.FailureReason, &out.WithoutSerial, &out.MissingSerialRows)
	if problem, ok := errors.AsType[*pgconn.PgError](err); ok && problem.ConstraintName == "imports_asset_preview_required" {
		return out, errImportPreviewRequired
	}
	if err == nil {
		out.ID, err = domain.ParseImportID(id)
	}
	out.FileKey = domain.UploadKey(file)
	return out, libraryError(err)
}
func exportRecord(row pgx.Row) (domain.ExportRecord, error) {
	var out domain.ExportRecord
	var id string
	err := row.Scan(&id, &out.Status, &out.ArchiveKey, &out.FailureReason, &out.CreatedAt, &out.FinishedAt, &out.ExpiresAt, &out.ArchiveSHA256)
	if err == nil {
		out.ID, err = domain.ParseExportID(id)
	}
	return out, libraryError(err)
}

func (s *TenantData) CreateImport(ctx context.Context, p auth.Principal, in domain.ImportRequest, requestID string) (domain.ImportRecord, error) {
	var out domain.ImportRecord
	err := WithTenantTx(ctx, s.pool, p.TenantID.String(), func(tx pgx.Tx) error {
		if err := lockLibraryKey(ctx, tx, p.TenantID.String(), "import-id", in.ID.String()); err != nil {
			return err
		}
		existing, err := importRecord(tx.QueryRow(ctx, "SELECT "+importCols+" FROM imports WHERE id=$1", in.ID.String()))
		if err == nil {
			if existing.Kind != in.Kind || existing.Mode != in.Mode || existing.FileKey != in.FileKey {
				return domain.ErrIdempotencyMismatch
			}
			out = existing
			return nil
		}
		if !errors.Is(err, domain.ErrNotFound) {
			return err
		}
		if err := checkIngestAdmission(ctx, tx); err != nil {
			return err
		}
		var upload string
		err = tx.QueryRow(ctx, `SELECT key FROM uploads WHERE key=$1 AND kind='import' AND uploaded_by=$2 AND purged_at IS NULL
			AND (referenced_at IS NOT NULL OR created_at>now()-interval '24 hours') FOR UPDATE`, string(in.FileKey), p.UserID.String()).Scan(&upload)
		if err != nil {
			return libraryError(err)
		}
		var sourceDigest []byte
		if in.Mode == "apply" {
			err = tx.QueryRow(ctx, `SELECT approved_import_digest($1,$2,$3)`, p.TenantID.String(), upload, in.Kind).Scan(&sourceDigest)
			if err != nil {
				return err
			}
			if len(sourceDigest) == 0 {
				return errImportPreviewRequired
			}
		}
		out, err = importRecord(tx.QueryRow(ctx, `INSERT INTO imports (id,tenant_id,kind,file_key,mode,requested_by,source_sha256)
			VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING `+importCols, in.ID.String(), p.TenantID.String(), in.Kind, upload, in.Mode, p.UserID.String(), sourceDigest))
		if err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `UPDATE uploads SET referenced_at=COALESCE(referenced_at,now()) WHERE key=$1`, upload); err != nil {
			return err
		}
		if _, err := s.queue.InsertTx(ctx, tx, domain.ImportJob{TenantID: p.TenantID, ImportID: in.ID}, &river.InsertOpts{Queue: "data", MaxAttempts: 3}); err != nil {
			return err
		}
		return recordIdentityAudit(ctx, tx, p.TenantID, p.UserID, "import_requested", "import", pgUUID(in.ID), requestID, nil)
	})
	return out, err
}

func (s *TenantData) CreateExport(ctx context.Context, p auth.Principal, id domain.ExportID, requestID string) (domain.ExportRecord, bool, error) {
	var out domain.ExportRecord
	var created bool
	err := WithTenantTx(ctx, s.pool, p.TenantID.String(), func(tx pgx.Tx) error {
		if err := lockLibraryKey(ctx, tx, p.TenantID.String(), "export", "active"); err != nil {
			return err
		}
		existing, err := exportRecord(tx.QueryRow(ctx, "SELECT "+exportCols+" FROM exports WHERE id=$1 AND NOT final_offboarding", id.String()))
		if err == nil {
			out = existing
			return nil
		}
		if !errors.Is(err, domain.ErrNotFound) {
			return err
		}
		out, err = exportRecord(tx.QueryRow(ctx, `INSERT INTO exports (id,tenant_id,requested_by) VALUES ($1,$2,$3) RETURNING `+exportCols, id.String(), p.TenantID.String(), p.UserID.String()))
		if err != nil {
			return err
		}
		if _, err := s.queue.InsertTx(ctx, tx, domain.ExportJob{TenantID: p.TenantID, ExportID: id}, &river.InsertOpts{Queue: "data", MaxAttempts: 3}); err != nil {
			return err
		}
		created = true
		return recordIdentityAudit(ctx, tx, p.TenantID, p.UserID, "export_requested", "export", pgUUID(id), requestID, nil)
	})
	return out, created, err
}

func (s *TenantData) Import(ctx context.Context, tenant domain.TenantID, id domain.ImportID) (domain.ImportRecord, error) {
	var out domain.ImportRecord
	err := WithTenantTx(ctx, s.pool, tenant.String(), func(tx pgx.Tx) error {
		var err error
		out, err = importRecord(tx.QueryRow(ctx, "SELECT "+importCols+" FROM imports WHERE id=$1", id.String()))
		return err
	})
	return out, err
}
func (s *TenantData) Imports(ctx context.Context, tenant domain.TenantID) ([]domain.ImportRecord, error) {
	out := make([]domain.ImportRecord, 0)
	err := WithTenantTx(ctx, s.pool, tenant.String(), func(tx pgx.Tx) error {
		rows, err := tx.Query(ctx, "SELECT "+importCols+" FROM imports ORDER BY created_at DESC,id DESC LIMIT 100")
		if err != nil {
			return err
		}
		out, err = pgx.CollectRows(rows, func(row pgx.CollectableRow) (domain.ImportRecord, error) { return importRecord(row) })
		return err
	})
	return out, err
}
func (s *TenantData) Export(ctx context.Context, tenant domain.TenantID, id domain.ExportID) (domain.ExportRecord, error) {
	var out domain.ExportRecord
	err := WithTenantTx(ctx, s.pool, tenant.String(), func(tx pgx.Tx) error {
		var err error
		out, err = exportRecord(tx.QueryRow(ctx, "SELECT "+exportCols+" FROM exports WHERE id=$1 AND NOT final_offboarding", id.String()))
		return err
	})
	return out, err
}

func (s *TenantData) Exports(ctx context.Context, tenant domain.TenantID, limit int, cursor *domain.ExportID) (domain.ExportList, error) {
	out := domain.ExportList{Items: []domain.ExportRecord{}}
	err := WithTenantTx(ctx, s.pool, tenant.String(), func(tx pgx.Tx) error {
		var idArg any
		var dateArg any
		if cursor != nil {
			var date time.Time
			if err := tx.QueryRow(ctx, `SELECT created_at FROM exports WHERE id=$1 AND NOT final_offboarding`, cursor.String()).Scan(&date); err != nil {
				return libraryError(err)
			}
			dateArg, idArg = date, cursor.String()
		}
		rows, err := tx.Query(ctx, "SELECT "+exportCols+` FROM exports
			WHERE NOT final_offboarding AND ($1::timestamptz IS NULL OR (created_at,id)<($1::timestamptz,$2::uuid))
			ORDER BY created_at DESC,id DESC LIMIT $3`, dateArg, idArg, limit+1)
		if err != nil {
			return err
		}
		out.Items, err = pgx.CollectRows(rows, func(row pgx.CollectableRow) (domain.ExportRecord, error) { return exportRecord(row) })
		return err
	})
	if len(out.Items) > limit {
		out.Items = out.Items[:limit]
		next := out.Items[len(out.Items)-1].ID.String()
		out.NextCursor = &next
	}
	return out, err
}
