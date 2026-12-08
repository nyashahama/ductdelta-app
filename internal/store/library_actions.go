package store

import (
	"context"
	"encoding/json"
	"net/http"

	"github.com/jackc/pgx/v5"
	"github.com/nyashahama/ductdelta-app/internal/domain"
)

type ManualPatch struct {
	Title    *string   `json:"title"`
	Kind     *string   `json:"kind"`
	ModelIDs *[]string `json:"equipment_model_ids"`
}

func (s *LibraryStore) UpdateManual(ctx context.Context, tenant, id, key string, version int, patch ManualPatch) (Manual, error) {
	var doc Manual
	signature, err := json.Marshal(struct {
		ID      string
		Version int
		Patch   ManualPatch
	}{id, version, patch})
	if err != nil {
		return doc, err
	}
	err = WithTenantTx(ctx, s.pool, tenant, func(tx pgx.Tx) error {
		var err error
		doc, err = libraryAction(ctx, tx, tenant, key, "patch_manual:"+string(signature), http.StatusOK, func() (Manual, error) {
			tag, err := tx.Exec(ctx, `UPDATE documents SET title=COALESCE($3,title),kind=COALESCE($4,kind)
				WHERE id=$1 AND version=$2`, id, version, patch.Title, patch.Kind)
			if err != nil {
				return Manual{}, libraryError(err)
			}
			if tag.RowsAffected() == 0 {
				current, err := getManual(ctx, tx, id)
				if err != nil {
					return Manual{}, err
				}
				return Manual{}, &domain.VersionMismatchError{Current: current}
			}
			if patch.ModelIDs != nil {
				if _, err := tx.Exec(ctx, `DELETE FROM document_models WHERE document_id=$1`, id); err != nil {
					return Manual{}, err
				}
				if _, err := linkModels(ctx, tx, tenant, id, *patch.ModelIDs); err != nil {
					return Manual{}, err
				}
			}
			return getManual(ctx, tx, id)
		})
		return err
	})
	return doc, err
}

func (s *LibraryStore) RetryManual(ctx context.Context, tenant, id, key string) (Manual, error) {
	var doc Manual
	err := WithTenantTx(ctx, s.pool, tenant, func(tx pgx.Tx) error {
		var err error
		doc, err = libraryAction(ctx, tx, tenant, key, "retry_manual:"+id, http.StatusAccepted, func() (Manual, error) {
			var status string
			var generation int
			var digest string
			if err := tx.QueryRow(ctx, `SELECT encode(sha256,'hex') FROM documents WHERE id=$1`, id).Scan(&digest); err != nil {
				return Manual{}, libraryError(err)
			}
			if err := lockLibraryKey(ctx, tx, tenant, "manual", digest); err != nil {
				return Manual{}, err
			}
			if err := tx.QueryRow(ctx, `SELECT status,ingest_generation FROM documents WHERE id=$1 FOR UPDATE`, id).Scan(&status, &generation); err != nil {
				return Manual{}, libraryError(err)
			}
			if status != "failed" && status != "ready_with_gaps" {
				return Manual{}, domain.ErrInvalidTransition
			}
			if _, err := tx.Exec(ctx, `UPDATE documents SET status='processing',failure_reason=NULL,ingest_generation=ingest_generation+1 WHERE id=$1`, id); err != nil {
				return Manual{}, libraryError(err)
			}
			if status == "failed" {
				if err := s.enqueue(ctx, tx, IngestDocument{Tenant: tenant, Document: id, Generation: generation + 1}); err != nil {
					return Manual{}, err
				}
			} else {
				if _, err := tx.Exec(ctx, `UPDATE pages SET status='pending',last_error=NULL,attempts=0,updated_at=now(),ingest_generation=ingest_generation+1
					WHERE document_id=$1 AND status='failed'`, id); err != nil {
					return Manual{}, err
				}
				if err := s.enqueuePendingPages(ctx, tx, tenant, id); err != nil {
					return Manual{}, err
				}
			}
			return getManual(ctx, tx, id)
		})
		return err
	})
	return doc, err
}

func (s *LibraryStore) DeleteManual(ctx context.Context, tenant, user, id string) error {
	return WithTenantTx(ctx, s.pool, tenant, func(tx pgx.Tx) error {
		args := DeleteDocumentObjects{Tenant: tenant, Document: id}
		err := tx.QueryRow(ctx, `DELETE FROM documents WHERE id=$1 RETURNING blob_key,COALESCE(page_count,0)`, id).
			Scan(&args.SourceKey, &args.PageCount)
		if err != nil {
			return libraryError(err)
		}
		if _, err := tx.Exec(ctx, `INSERT INTO audit_log (tenant_id,user_id,action,subject_type,subject_id)
			VALUES ($1,$2,'document.delete','document',$3)`, tenant, user, id); err != nil {
			return err
		}
		return s.enqueue(ctx, tx, args)
	})
}

func (s *LibraryStore) MarkUploadPurged(ctx context.Context, tenant, key string) error {
	return WithTenantTx(ctx, s.pool, tenant, func(tx pgx.Tx) error {
		_, err := tx.Exec(ctx, `UPDATE uploads SET purged_at=now() WHERE key=$1 AND purged_at IS NULL`, key)
		return err
	})
}

type ManualPage struct {
	ID            string   `json:"id"`
	DocumentID    string   `json:"document_id"`
	DocumentTitle string   `json:"document_title"`
	Number        int      `json:"number"`
	Kind          string   `json:"kind"`
	Text          string   `json:"text"`
	ImageKey      string   `json:"-"`
	ImageURL      string   `json:"image_url"`
	Warnings      []string `json:"warnings"`
}

func (s *LibraryStore) ManualPage(ctx context.Context, tenant, id string) (ManualPage, error) {
	var p ManualPage
	err := WithTenantTx(ctx, s.pool, tenant, func(tx pgx.Tx) error {
		return tx.QueryRow(ctx, `SELECT p.id::text,d.id::text,d.title,p.number,p.kind,p.text,p.image_key,p.warnings
			FROM pages p JOIN documents d ON d.id=p.document_id WHERE p.id=$1 AND p.status='done'`, id).
			Scan(&p.ID, &p.DocumentID, &p.DocumentTitle, &p.Number, &p.Kind, &p.Text, &p.ImageKey, &p.Warnings)
	})
	return p, libraryError(err)
}

func (s *LibraryStore) enqueuePendingPages(ctx context.Context, tx pgx.Tx, tenant, id string) error {
	rows, err := tx.Query(ctx, `SELECT id::text,number,ingest_generation FROM pages WHERE document_id=$1 AND status='pending'`, id)
	if err != nil {
		return err
	}
	args, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (ProcessPage, error) {
		a := ProcessPage{Tenant: tenant, Document: id}
		err := row.Scan(&a.Page, &a.Number, &a.Generation)
		return a, err
	})
	if err != nil {
		return err
	}
	for _, a := range args {
		if err := s.enqueue(ctx, tx, a); err != nil {
			return err
		}
	}
	return nil
}
