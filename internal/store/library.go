package store

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/nyashahama/ductdelta-app/internal/auth"
	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/riverqueue/river"
	"github.com/riverqueue/river/rivertype"
)

type LibraryQueue interface {
	InsertTx(context.Context, pgx.Tx, river.JobArgs, *river.InsertOpts) (*rivertype.JobInsertResult, error)
}

type LibraryStore struct {
	pool  *pgxpool.Pool
	queue LibraryQueue
}

func NewLibraryStore(pool *pgxpool.Pool, queue LibraryQueue) *LibraryStore {
	return &LibraryStore{pool: pool, queue: queue}
}

type UploadSlot struct {
	Key, Kind, ContentType string
	UploadedBy             string
	Bytes                  int64
	SHA256                 []byte
	CreatedAt              time.Time
	ReferencedAt           *time.Time
}

func (s *LibraryStore) CreateUpload(ctx context.Context, tenantID, userID string, slot UploadSlot) error {
	return WithTenantTx(ctx, s.pool, tenantID, func(tx pgx.Tx) error {
		if err := checkIngestAdmission(ctx, tx); err != nil {
			return err
		}
		if slot.Kind == "manual" {
			var duplicate bool
			if err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT FROM documents
				WHERE tenant_id=$1 AND sha256=$2 AND status <> 'failed')`, tenantID, slot.SHA256).Scan(&duplicate); err != nil {
				return err
			}
			if !duplicate {
				if err := checkNewManualCapacity(ctx, tx, tenantID); err != nil {
					return err
				}
			}
		}
		_, err := tx.Exec(ctx, `
			INSERT INTO uploads (key,tenant_id,kind,content_type,bytes,sha256,uploaded_by)
			VALUES ($1,$2,$3,$4,$5,$6,$7)`, slot.Key, tenantID, slot.Kind, slot.ContentType, slot.Bytes, slot.SHA256, userID)
		return err
	})
}

func (s *LibraryStore) Upload(ctx context.Context, tenantID, key string) (UploadSlot, error) {
	var slot UploadSlot
	err := WithTenantTx(ctx, s.pool, tenantID, func(tx pgx.Tx) error {
		return tx.QueryRow(ctx, `SELECT key,kind,content_type,bytes,sha256,created_at,referenced_at,uploaded_by::text
			FROM uploads WHERE key=$1 AND purged_at IS NULL`, key).
			Scan(&slot.Key, &slot.Kind, &slot.ContentType, &slot.Bytes, &slot.SHA256, &slot.CreatedAt, &slot.ReferencedAt, &slot.UploadedBy)
	})
	return slot, libraryError(err)
}

const manualColumns = `d.id::text,d.title,d.kind,d.status,d.failure_reason,d.page_count,d.version,d.created_at,
	(SELECT count(*) FROM pages p WHERE p.document_id=d.id AND p.status='done'),
	ARRAY(SELECT number FROM pages p WHERE p.document_id=d.id AND p.status='failed' ORDER BY number),
	COALESCE((SELECT jsonb_agg(jsonb_build_object('id',e.id,'manufacturer',m.name,'family',e.family,'kind',e.kind) ORDER BY e.id)
		FROM document_models dm JOIN equipment_models e ON dm.equipment_model_id=e.id
		JOIN manufacturers m ON e.manufacturer_id=m.id WHERE dm.document_id=d.id),'[]'::jsonb)`

func scanManual(row pgx.Row) (domain.Manual, error) {
	var d domain.Manual
	err := row.Scan(&d.ID, &d.Title, &d.Kind, &d.Status, &d.FailureReason, &d.PageCount, &d.Version, &d.CreatedAt,
		&d.PagesDone, &d.FailedPages, &d.EquipmentModels)
	d.PagesFailed = len(d.FailedPages)
	return d, libraryError(err)
}

func getManual(ctx context.Context, tx pgx.Tx, id string) (domain.Manual, error) {
	return scanManual(tx.QueryRow(ctx, "SELECT "+manualColumns+" FROM documents d WHERE d.id=$1", id))
}

func (s *LibraryStore) Manual(ctx context.Context, tenant, id string) (domain.Manual, error) {
	var d domain.Manual
	err := WithTenantTx(ctx, s.pool, tenant, func(tx pgx.Tx) error {
		var err error
		d, err = getManual(ctx, tx, id)
		return err
	})
	return d, err
}

func (s *LibraryStore) Manuals(ctx context.Context, tenant string, f domain.ManualFilter) (domain.ManualList, error) {
	out := domain.ManualList{Items: []domain.Manual{}}
	err := WithTenantTx(ctx, s.pool, tenant, func(tx pgx.Tx) error {
		rows, err := tx.Query(ctx, "SELECT "+manualColumns+` FROM documents d
			WHERE (NULLIF($1,'') IS NULL OR d.status=$1)
			  AND (NULLIF($2,'') IS NULL OR EXISTS (SELECT 1 FROM document_models dm WHERE dm.document_id=d.id AND dm.equipment_model_id=NULLIF($2,'')::uuid))
			  AND (NULLIF($3,'') IS NULL OR d.id<NULLIF($3,'')::uuid)
			ORDER BY d.id DESC LIMIT $4`, f.Status, f.Model, f.BeforeID, f.Limit+1)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			doc, err := scanManual(rows)
			if err != nil {
				return err
			}
			out.Items = append(out.Items, doc)
		}
		return rows.Err()
	})
	if len(out.Items) > f.Limit {
		out.Items = out.Items[:f.Limit]
		out.NextCursor = &out.Items[len(out.Items)-1].ID
	}
	return out, err
}

// ReplayManualRegistration returns the acknowledged document during a pause without
// reading its source object, changing model links, or queuing another job.
func (s *LibraryStore) ReplayManualRegistration(ctx context.Context, tenant string, input domain.ManualInput) (domain.Manual, error) {
	var doc domain.Manual
	err := WithTenantTx(ctx, s.pool, tenant, func(tx pgx.Tx) error {
		var id string
		err := tx.QueryRow(ctx, `SELECT d.id::text FROM documents d
			WHERE d.id=$1 AND d.blob_key=$2 AND d.title=$3 AND d.kind=$4
			AND NOT EXISTS (SELECT FROM unnest($5::text[]) requested(id)
				WHERE NOT EXISTS (SELECT FROM document_models m WHERE m.document_id=d.id AND m.equipment_model_id::text=requested.id))`,
			input.ID, input.Key, input.Title, input.Kind, input.ModelIDs).Scan(&id)
		if errors.Is(err, pgx.ErrNoRows) {
			return domain.ErrStoragePressure
		}
		if err != nil {
			return err
		}
		doc, err = getManual(ctx, tx, id)
		return err
	})
	return doc, err
}

func (s *LibraryStore) RegisterManual(ctx context.Context, actor auth.Principal, input domain.ManualInput, requestID string) (domain.Manual, bool, error) {
	tenant := actor.TenantID.String()
	var doc domain.Manual
	var created bool
	err := WithTenantTx(ctx, s.pool, tenant, func(tx pgx.Tx) error {
		if err := checkIngestAdmission(ctx, tx); err != nil {
			return err
		}
		var hash []byte
		var used *time.Time
		err := tx.QueryRow(ctx, `SELECT sha256,referenced_at FROM uploads
			WHERE key=$1 AND kind='manual' AND purged_at IS NULL
			  AND (referenced_at IS NOT NULL OR created_at > now()-interval '24 hours') FOR UPDATE`, input.Key).Scan(&hash, &used)
		if err != nil {
			return libraryError(err)
		}
		if err := lockLibraryKey(ctx, tx, tenant, "manual", fmt.Sprintf("%x", hash)); err != nil {
			return err
		}
		id := input.ID
		var removed bool
		if err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM audit_log WHERE action='document.delete' AND subject_id=$1)`, id).Scan(&removed); err != nil {
			return err
		}
		if removed {
			return domain.ErrConflict
		}
		var priorKey, priorTitle, priorKind string
		err = tx.QueryRow(ctx, `SELECT blob_key,title,kind FROM documents WHERE id=$1 FOR UPDATE`, id).Scan(&priorKey, &priorTitle, &priorKind)
		switch {
		case err == nil:
			if priorKey != input.Key || priorTitle != input.Title || priorKind != input.Kind {
				return domain.ErrConflict
			}
		case !errors.Is(err, pgx.ErrNoRows):
			return err
		default:
			err = tx.QueryRow(ctx, `SELECT id::text FROM documents WHERE sha256=$1 AND status <> 'failed' FOR UPDATE`, hash).Scan(&id)
			if errors.Is(err, pgx.ErrNoRows) {
				if used != nil {
					return domain.ErrConflict
				}
				if err := lockLibraryKey(ctx, tx, tenant, "quota", "documents"); err != nil {
					return err
				}
				if err := checkNewManualCapacity(ctx, tx, tenant); err != nil {
					return err
				}
				id = input.ID
				if _, err := tx.Exec(ctx, `INSERT INTO documents (id,tenant_id,title,kind,blob_key,sha256,uploaded_by)
					VALUES ($1,$2,$3,$4,$5,$6,$7)`, id, tenant, input.Title, input.Kind, input.Key, hash, actor.UserID.String()); err != nil {
					return libraryError(err)
				}
				if _, err := tx.Exec(ctx, `UPDATE uploads SET referenced_at=now() WHERE key=$1`, input.Key); err != nil {
					return err
				}
				if err := s.enqueue(ctx, tx, domain.IngestDocument{Tenant: tenant, Document: id, Generation: 1}); err != nil {
					return err
				}
				created = true
			} else if err != nil {
				return err
			}
		}
		added, err := linkModels(ctx, tx, tenant, id, input.ModelIDs)
		if err != nil {
			return err
		}
		if len(added) > 0 && !created {
			if _, err := tx.Exec(ctx, `UPDATE documents SET updated_at=now() WHERE id=$1`, id); err != nil {
				return err
			}
		}
		doc, err = getManual(ctx, tx, id)
		if err != nil || (!created && len(added) == 0) {
			return err
		}
		documentID, err := domain.ParseDocumentID(id)
		if err != nil {
			return err
		}
		action := "document.upload"
		if !created {
			action = "document.models_linked"
		}
		return recordIdentityAudit(ctx, tx, actor.TenantID, actor.UserID, action, "document", pgUUID(documentID), requestID, map[string]any{"equipment_model_ids": added})
	})
	return doc, created, err
}

func linkModels(ctx context.Context, tx pgx.Tx, tenant, id string, ids []string) ([]string, error) {
	rows, err := tx.Query(ctx, `INSERT INTO document_models (tenant_id, document_id, equipment_model_id)
		SELECT $1,$2,v::uuid FROM unnest($3::text[]) AS v ON CONFLICT DO NOTHING
		RETURNING equipment_model_id::text`, tenant, id, ids)
	if err != nil {
		return nil, libraryError(err)
	}
	added, err := pgx.CollectRows(rows, pgx.RowTo[string])
	return added, libraryError(err)
}

func lockLibraryKey(ctx context.Context, tx pgx.Tx, tenant, kind, key string) error {
	_, err := tx.Exec(ctx, `SELECT pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended($1,0))`, tenant+"|"+kind+"|"+key)
	return err
}

func libraryError(err error) error {
	if errors.Is(err, pgx.ErrNoRows) {
		return domain.ErrNotFound
	}
	if pgErr, ok := errors.AsType[*pgconn.PgError](err); ok {
		switch pgErr.Code {
		case "23503", "23514":
			return domain.ErrValidation
		case "23505":
			return domain.ErrConflict
		}
	}
	return err
}

func libraryAction(ctx context.Context, tx pgx.Tx, tenant, key, signature string, statusCode int, prepare func() (domain.Manual, error)) (domain.Manual, error) {
	var result domain.Manual
	if err := lockLibraryKey(ctx, tx, tenant, "idempotency", key); err != nil {
		return result, err
	}
	hash := sha256.Sum256([]byte(signature))
	var storedHash []byte
	var response json.RawMessage
	err := tx.QueryRow(ctx, `SELECT request_hash,response FROM idempotency_keys WHERE key=$1`, key).Scan(&storedHash, &response)
	if err == nil {
		if string(storedHash) != string(hash[:]) {
			return result, domain.ErrIdempotencyMismatch
		}
		err := json.Unmarshal(response, &result)
		return result, err
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return result, err
	}
	result, err = prepare()
	if err != nil {
		return domain.Manual{}, err
	}
	_, err = tx.Exec(ctx, `INSERT INTO idempotency_keys (tenant_id,key,request_hash,status_code,response) VALUES ($1,$2,$3,$4,$5)`, tenant, key, hash[:], statusCode, result)
	return result, err
}
