package store

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"

	"github.com/jackc/pgx/v5"
	"github.com/nyashahama/ductdelta-app/internal/auth"
	"github.com/nyashahama/ductdelta-app/internal/domain"
)

func (s *LibraryStore) UpdateManual(ctx context.Context, tenant, id, key string, version int, patch domain.ManualPatch) (domain.Manual, error) {
	var doc domain.Manual
	signature, err := json.Marshal(struct {
		ID      string
		Version int
		Patch   domain.ManualPatch
	}{id, version, patch})
	if err != nil {
		return doc, err
	}
	err = WithTenantTx(ctx, s.pool, tenant, func(tx pgx.Tx) error {
		var err error
		doc, err = libraryAction(ctx, tx, tenant, key, "patch_manual:"+string(signature), http.StatusOK, func() (domain.Manual, error) {
			tag, err := tx.Exec(ctx, `UPDATE documents SET title=COALESCE($3,title),kind=COALESCE($4,kind)
				WHERE id=$1 AND version=$2`, id, version, patch.Title, patch.Kind)
			if err != nil {
				return domain.Manual{}, libraryError(err)
			}
			if tag.RowsAffected() == 0 {
				current, err := getManual(ctx, tx, id)
				if err != nil {
					return domain.Manual{}, err
				}
				return domain.Manual{}, &domain.VersionMismatchError{Current: current}
			}
			if patch.ModelIDs != nil {
				if _, err := tx.Exec(ctx, `DELETE FROM document_models WHERE document_id=$1`, id); err != nil {
					return domain.Manual{}, err
				}
				if _, err := linkModels(ctx, tx, tenant, id, *patch.ModelIDs); err != nil {
					return domain.Manual{}, err
				}
			}
			return getManual(ctx, tx, id)
		})
		return err
	})
	return doc, err
}

func (s *LibraryStore) RetryManual(ctx context.Context, tenant, id, key string) (domain.Manual, error) {
	var doc domain.Manual
	err := WithTenantTx(ctx, s.pool, tenant, func(tx pgx.Tx) error {
		var err error
		doc, err = libraryAction(ctx, tx, tenant, key, "retry_manual:"+id, http.StatusAccepted, func() (domain.Manual, error) {
			var status string
			var generation int
			var digest string
			if err := tx.QueryRow(ctx, `SELECT encode(sha256,'hex') FROM documents WHERE id=$1`, id).Scan(&digest); err != nil {
				return domain.Manual{}, libraryError(err)
			}
			if err := lockLibraryKey(ctx, tx, tenant, "manual", digest); err != nil {
				return domain.Manual{}, err
			}
			if err := tx.QueryRow(ctx, `SELECT status,ingest_generation FROM documents WHERE id=$1 FOR UPDATE`, id).Scan(&status, &generation); err != nil {
				return domain.Manual{}, libraryError(err)
			}
			if status != "failed" && status != "ready_with_gaps" {
				return domain.Manual{}, domain.ErrInvalidTransition
			}
			if status == "failed" {
				if err := checkManualPageCapacity(ctx, tx, tenant, 1); err != nil {
					return domain.Manual{}, err
				}
			}
			if _, err := tx.Exec(ctx, `UPDATE documents SET status='processing',failure_reason=NULL,ingest_generation=ingest_generation+1 WHERE id=$1`, id); err != nil {
				return domain.Manual{}, libraryError(err)
			}
			if status == "failed" {
				if err := s.enqueue(ctx, tx, domain.IngestDocument{Tenant: tenant, Document: id, Generation: generation + 1}); err != nil {
					return domain.Manual{}, err
				}
			} else {
				if _, err := tx.Exec(ctx, `UPDATE pages SET status='pending',last_error=NULL,attempts=0,updated_at=now(),ingest_generation=ingest_generation+1
					WHERE document_id=$1 AND status='failed'`, id); err != nil {
					return domain.Manual{}, err
				}
				if err := s.enqueuePendingPages(ctx, tx, tenant, id); err != nil {
					return domain.Manual{}, err
				}
			}
			return getManual(ctx, tx, id)
		})
		return err
	})
	return doc, err
}

func (s *LibraryStore) DeleteManual(ctx context.Context, actor auth.Principal, id domain.DocumentID, requestID string) error {
	return WithTenantTx(ctx, s.pool, actor.TenantID.String(), func(tx pgx.Tx) error {
		args := domain.DeleteDocumentObjects{Tenant: actor.TenantID.String(), Document: id.String()}
		err := tx.QueryRow(ctx, `SELECT blob_key FROM documents WHERE id=$1`, pgUUID(id)).Scan(&args.SourceKey)
		if err != nil {
			return libraryError(err)
		}
		// Keep legacy registered sources out of the unreferenced upload sweep.
		if _, err := tx.Exec(ctx, `UPDATE uploads SET referenced_at=COALESCE(referenced_at,now()) WHERE key=$1`, args.SourceKey); err != nil {
			return err
		}
		// Registration locks the upload before the document as well.
		if err := tx.QueryRow(ctx, `DELETE FROM documents WHERE id=$1 RETURNING COALESCE(page_count,0)`, pgUUID(id)).Scan(&args.PageCount); err != nil {
			return libraryError(err)
		}
		if _, _, err := prepareManualPurge(ctx, tx, args.Tenant, args.SourceKey, false); err != nil {
			return err
		}
		if err := recordIdentityAudit(ctx, tx, actor.TenantID, actor.UserID, "document.delete", "document", pgUUID(id), requestID, nil); err != nil {
			return err
		}
		return s.enqueue(ctx, tx, args)
	})
}

// PrepareManualPurge checks the archive receipt and any other references to the source.
func (s *LibraryStore) PrepareManualPurge(ctx context.Context, tenant, key string) (ready, removeSource bool, err error) {
	err = WithTenantTx(ctx, s.pool, tenant, func(tx pgx.Tx) error {
		var err error
		ready, removeSource, err = prepareManualPurge(ctx, tx, tenant, key, true)
		return err
	})
	return ready, removeSource, err
}

func prepareManualPurge(ctx context.Context, tx pgx.Tx, tenant, key string, release bool) (ready, removeSource bool, err error) {
	var purged bool
	err = tx.QueryRow(ctx, `SELECT purged_at IS NOT NULL FROM uploads WHERE key=$1 AND kind='manual' FOR UPDATE`, key).Scan(&purged)
	if errors.Is(err, pgx.ErrNoRows) {
		return false, false, nil
	}
	if err != nil {
		return false, false, err
	}
	var shared bool
	if err := tx.QueryRow(ctx, `SELECT EXISTS(SELECT FROM documents WHERE blob_key=$1)`, key).Scan(&shared); err != nil {
		return false, false, err
	}
	if purged || shared {
		return true, false, nil
	}
	err = tx.QueryRow(ctx, `SELECT request_source_archive($1,$2,$3)`, tenant, key, release).Scan(&ready)
	return ready, true, err
}

func (s *LibraryStore) MarkUploadPurged(ctx context.Context, tenant, key string) error {
	return WithTenantTx(ctx, s.pool, tenant, func(tx pgx.Tx) error {
		_, err := tx.Exec(ctx, `UPDATE uploads SET purged_at=now() WHERE key=$1 AND purged_at IS NULL`, key)
		return err
	})
}

// ManualPage is the shared library page returned by the repository.
type ManualPage = domain.ManualPage

func (s *LibraryStore) ManualPage(ctx context.Context, tenant, id string) (domain.ManualPage, error) {
	var p domain.ManualPage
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
	args, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (domain.ProcessPage, error) {
		a := domain.ProcessPage{Tenant: tenant, Document: id}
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
