package store

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"io"
	"path"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/riverqueue/river"
)

var exportTableQueries = []struct{ name, query string }{
	{"tenant", `SELECT to_jsonb(t) FROM tenants t ORDER BY id`},
	{"users", `SELECT to_jsonb(t) FROM users t ORDER BY id`},
	{"manual_contacts", `SELECT to_jsonb(t) FROM manual_contacts t`},
	{"sites", `SELECT to_jsonb(t)-'create_fingerprint' FROM sites t ORDER BY id`},
	{"assets", `SELECT to_jsonb(t)-'create_fingerprint' FROM assets t ORDER BY id`},
	{"equipment_models", `SELECT to_jsonb(t)||jsonb_build_object('manufacturer',m.name) FROM equipment_models t
		JOIN manufacturers m ON m.id=t.manufacturer_id WHERE t.contributed_by=current_tenant() ORDER BY t.id`},
	{"documents", `SELECT to_jsonb(t)-ARRAY['ingest_generation','ingest_uses_batch'] FROM documents t ORDER BY id`},
	{"document_models", `SELECT to_jsonb(t) FROM document_models t ORDER BY document_id,equipment_model_id`},
	{"jobs", `SELECT to_jsonb(t)-'create_fingerprint' FROM jobs t ORDER BY id`},
	{"job_reopenings", `SELECT to_jsonb(t) FROM job_reopenings t ORDER BY job_id,closed_version`},
	{"job_follow_ups", `SELECT to_jsonb(t) FROM job_follow_ups t ORDER BY job_id,job_version`},
	{"sessions", `SELECT to_jsonb(t)-ARRAY['pending_step_for_seq','pending_step_attempt','pending_step_lease_until'] FROM sessions t ORDER BY id`},
	{"session_events", `SELECT to_jsonb(t) FROM session_events t ORDER BY session_id,seq`},
	{"lead_requests", `SELECT to_jsonb(t) FROM lead_requests t ORDER BY session_id,requested_at,id`},
	{"fix_records", `SELECT to_jsonb(t)-'create_fingerprint' FROM fix_records t ORDER BY id`},
	{"fix_reviews", `SELECT to_jsonb(t) FROM fix_reviews t ORDER BY fix_record_id,fix_version`},
	{"parts_used", `SELECT to_jsonb(t) FROM parts_used t ORDER BY id`},
	{"refrigerant_log", `SELECT to_jsonb(t) FROM refrigerant_log t ORDER BY id`},
	{"callbacks", `SELECT to_jsonb(t) FROM callbacks t ORDER BY id`},
	{"imports", `SELECT to_jsonb(t)-ARRAY['rows_processed','source_sha256','asset_preview_rows','asset_preview_completed'] FROM imports t ORDER BY id`},
	{"audit_log", `SELECT to_jsonb(t) FROM audit_log t ORDER BY id`},
}

type ExportSnapshot struct {
	tx         pgx.Tx
	TenantName string
	Files      []domain.ArchiveFile
}

func (s ExportSnapshot) TableNames() []string {
	names := make([]string, 0, len(exportTableQueries))
	for _, table := range exportTableQueries {
		names = append(names, table.name)
	}
	return names
}

func (s ExportSnapshot) WriteTable(ctx context.Context, name string, w io.Writer) (int, error) {
	var query string
	for _, table := range exportTableQueries {
		if table.name == name {
			query = table.query
			break
		}
	}
	if query == "" {
		return 0, fmt.Errorf("unknown export table")
	}
	rows, err := s.tx.Query(ctx, query)
	if err != nil {
		return 0, err
	}
	defer rows.Close()
	count := 0
	for rows.Next() {
		var payload json.RawMessage
		if err := rows.Scan(&payload); err != nil {
			return count, err
		}
		if _, err := w.Write(append(payload, '\n')); err != nil {
			return count, err
		}
		count++
	}
	return count, rows.Err()
}

func (s *TenantData) StartExport(ctx context.Context, job domain.ExportJob) error {
	return WithTenantTx(ctx, s.pool, job.TenantID.String(), func(tx pgx.Tx) error {
		_, err := tx.Exec(ctx, `UPDATE exports SET status='running' WHERE id=$1 AND status='queued'`, job.ExportID.String())
		return err
	})
}

func (s *TenantData) BuildExport(ctx context.Context, job domain.ExportJob, write func(ExportSnapshot, string) ([]byte, error)) error {
	return pgx.BeginTxFunc(ctx, s.pool, pgx.TxOptions{IsoLevel: pgx.RepeatableRead}, func(tx pgx.Tx) error {
		if err := SetTenant(ctx, tx, job.TenantID.String()); err != nil {
			return err
		}
		var status, name, email string
		var finalOffboarding bool
		err := tx.QueryRow(ctx, `SELECT e.status,t.name,u.email::text,e.final_offboarding FROM exports e
			JOIN tenants t ON t.id=e.tenant_id JOIN users u ON u.id=e.requested_by
			WHERE e.id=$1 FOR UPDATE OF e`, job.ExportID.String()).Scan(&status, &name, &email, &finalOffboarding)
		if err != nil {
			return libraryError(err)
		}
		if status != "running" {
			return nil
		}
		files, err := archiveFiles(ctx, tx, job.TenantID)
		if err != nil {
			return err
		}
		key := "t/" + job.TenantID.String() + "/exports/" + job.ExportID.String() + ".tar.gz"
		data := ExportSnapshot{tx: tx, TenantName: name, Files: files}
		digest, err := write(data, key)
		if err != nil {
			return err
		}
		if len(digest) != sha256.Size {
			return fmt.Errorf("export writer returned no SHA-256")
		}
		if _, err := tx.Exec(ctx, `UPDATE exports SET status='ready',archive_key=$2,archive_sha256=$3,finished_at=now(),expires_at=now()+interval '7 days'
			WHERE id=$1`, job.ExportID.String(), key, digest); err != nil {
			return err
		}
		if finalOffboarding {
			return nil
		}
		message := domain.EmailMessage{IdempotencyKey: "export_ready/" + job.ExportID.String(),
			Template: "export_ready", To: email, Vars: map[string]string{"ExportID": job.ExportID.String()}}
		_, err = s.queue.InsertTx(ctx, tx, message, &river.InsertOpts{Queue: "urgent", MaxAttempts: 5, UniqueOpts: river.UniqueOpts{ByArgs: true, ByPeriod: 24 * time.Hour}})
		return err
	})
}

func archiveFiles(ctx context.Context, tx pgx.Tx, tenant domain.TenantID) ([]domain.ArchiveFile, error) {
	rows, err := tx.Query(ctx, `SELECT d.blob_key,'manuals/'||d.id::text||'.pdf','manual',u.content_type,u.bytes,
		CASE WHEN u.sha256=d.sha256 THEN d.sha256 END FROM documents d
		JOIN uploads u ON u.tenant_id=d.tenant_id AND u.key=d.blob_key WHERE u.purged_at IS NULL
		UNION ALL
		SELECT key,CASE kind WHEN 'photo' THEN 'photos/' ELSE 'audio/' END || split_part(key,'/',4),kind,content_type,bytes,sha256
		FROM uploads WHERE purged_at IS NULL AND referenced_at IS NOT NULL AND kind IN ('photo','audio')
		AND (kind<>'audio' OR created_at>now()-interval '90 days') ORDER BY 2`)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (domain.ArchiveFile, error) {
		var file domain.ArchiveFile
		if err := row.Scan(&file.Key, &file.Name, &file.Kind, &file.ContentType, &file.Bytes, &file.SHA256); err != nil {
			return file, err
		}
		if file.Kind == "manual" && len(file.SHA256) == 0 {
			return file, fmt.Errorf("manual digest differs between document and upload")
		}
		if !strings.HasPrefix(file.Key, "t/"+tenant.String()+"/uploads/") ||
			path.Base(file.Name) == "." || strings.HasSuffix(file.Name, "/") || path.Clean(file.Name) != file.Name {
			return file, fmt.Errorf("invalid tenant archive file")
		}
		return file, nil
	})
}

func (s *TenantData) FailExport(ctx context.Context, job domain.ExportJob, reason string) error {
	return WithTenantTx(ctx, s.pool, job.TenantID.String(), func(tx pgx.Tx) error {
		_, err := tx.Exec(ctx, `UPDATE exports SET status='failed',failure_reason=$2,finished_at=now()
			WHERE id=$1 AND status IN ('queued','running')`, job.ExportID.String(), reason)
		return err
	})
}
func (s *TenantData) DueExportTenants(ctx context.Context) ([]domain.TenantID, error) {
	rows, err := s.pool.Query(ctx, `SELECT id::text FROM due_export_tenants() id`)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (domain.TenantID, error) {
		var raw string
		if err := row.Scan(&raw); err != nil {
			return domain.TenantID{}, err
		}
		return domain.ParseTenantID(raw)
	})
}
func (s *TenantData) ExpireExports(ctx context.Context, tenant domain.TenantID, remove func(context.Context, string) error) error {
	for {
		expired := false
		err := WithTenantTx(ctx, s.pool, tenant.String(), func(tx pgx.Tx) error {
			var id, key string
			err := tx.QueryRow(ctx, `SELECT id::text,archive_key FROM exports WHERE status='ready' AND expires_at<=now()
				ORDER BY expires_at,id LIMIT 1 FOR UPDATE SKIP LOCKED`).Scan(&id, &key)
			if err == pgx.ErrNoRows {
				return nil
			}
			if err != nil {
				return err
			}
			if err := remove(ctx, key); err != nil {
				return err
			}
			_, err = tx.Exec(ctx, `UPDATE exports SET status='expired',archive_key=NULL WHERE id=$1`, id)
			expired = err == nil
			return err
		})
		if err != nil || !expired {
			return err
		}
	}
}
