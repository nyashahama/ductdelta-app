package store

import (
	"context"
	"strconv"

	"github.com/jackc/pgx/v5"
	"github.com/pgvector/pgvector-go"
)

type IngestSource struct {
	Key    string
	Bytes  int64
	SHA256 []byte
}

func (s *LibraryStore) IngestSource(ctx context.Context, a IngestDocument) (IngestSource, error) {
	var source IngestSource
	err := WithTenantTx(ctx, s.pool, a.Tenant, func(tx pgx.Tx) error {
		return tx.QueryRow(ctx, `SELECT u.key,u.bytes,d.sha256 FROM documents d JOIN uploads u ON u.key=d.blob_key
			WHERE d.id=$1 AND d.ingest_generation=$2 AND d.status IN ('uploaded','processing') AND u.purged_at IS NULL`, a.Document, a.Generation).
			Scan(&source.Key, &source.Bytes, &source.SHA256)
	})
	return source, libraryError(err)
}

func (s *LibraryStore) StartIngestPages(ctx context.Context, a IngestDocument, count int) error {
	return WithTenantTx(ctx, s.pool, a.Tenant, func(tx pgx.Tx) error {
		result, err := tx.Exec(ctx, `UPDATE documents SET status='processing',page_count=$2
			WHERE id=$1 AND ingest_generation=$3 AND status IN ('uploaded','processing')`, a.Document, count, a.Generation)
		if err != nil || result.RowsAffected() == 0 {
			return err
		}
		if _, err := tx.Exec(ctx, `INSERT INTO pages (tenant_id,document_id,number)
			SELECT $1,$2,series FROM generate_series(1,$3::integer) AS series
			ON CONFLICT (document_id,number) DO NOTHING`, a.Tenant, a.Document, count); err != nil {
			return err
		}
		return s.enqueuePendingPages(ctx, tx, a.Tenant, a.Document)
	})
}

func (s *LibraryStore) FailIngest(ctx context.Context, a IngestDocument, reason string) error {
	return WithTenantTx(ctx, s.pool, a.Tenant, func(tx pgx.Tx) error {
		_, err := tx.Exec(ctx, `UPDATE documents SET status='failed',failure_reason=$2
			WHERE id=$1 AND ingest_generation=$3 AND status IN ('uploaded','processing') AND page_count IS NULL`, a.Document, reason, a.Generation)
		return err
	})
}

func (s *LibraryStore) PendingPageSource(ctx context.Context, a ProcessPage) (IngestSource, error) {
	var source IngestSource
	err := WithTenantTx(ctx, s.pool, a.Tenant, func(tx pgx.Tx) error {
		return tx.QueryRow(ctx, `SELECT u.key,u.bytes,d.sha256 FROM pages p JOIN documents d ON p.document_id=d.id
			JOIN uploads u ON u.key=d.blob_key WHERE p.id=$1 AND d.id=$2 AND p.number=$3 AND p.status='pending'
			AND p.ingest_generation=$4 AND d.status='processing' AND u.purged_at IS NULL`, a.Page, a.Document, a.Number, a.Generation).
			Scan(&source.Key, &source.Bytes, &source.SHA256)
	})
	return source, libraryError(err)
}

type PageFault struct {
	Code           string   `json:"code"`
	Meaning        string   `json:"meaning"`
	ProbableCauses []string `json:"probable_causes"`
}
type PagePart struct {
	Number      string `json:"part_number"`
	Description string `json:"description"`
}
type ProcessedPage struct {
	Text, TextSource, Kind string
	Warnings               []string
	Faults                 []PageFault
	Parts                  []PagePart
}

func PageImageKey(tenant, document string, number int) string {
	return "t/" + tenant + "/pages/" + document + "/" + strconv.Itoa(number) + ".png"
}

func (s *LibraryStore) CompletePage(ctx context.Context, a ProcessPage, page ProcessedPage, attempt int, writeImage func(context.Context, string) error) error {
	return WithTenantTx(ctx, s.pool, a.Tenant, func(tx pgx.Tx) error {
		if err := lockProcessingDocument(ctx, tx, a.Document); err != nil {
			return err
		}
		key := PageImageKey(a.Tenant, a.Document, a.Number)
		tag, err := tx.Exec(ctx, `UPDATE pages SET status='done',image_key=$4,text=$5,text_source=$6,kind=$7,
			warnings=COALESCE($8::text[],'{}'),embedding=NULL,attempts=$9,last_error=NULL,updated_at=now()
			WHERE id=$1 AND document_id=$2 AND number=$3 AND ingest_generation=$10 AND status='pending'`,
			a.Page, a.Document, a.Number, key, page.Text, page.TextSource, page.Kind, page.Warnings, attempt, a.Generation)
		if err != nil || tag.RowsAffected() == 0 {
			return err
		}
		// Hold the document lock until the object is written. If deletion was
		// queued first, the stale job never recreates objects after the purge.
		if err := writeImage(ctx, key); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `DELETE FROM fault_codes WHERE page_id=$1`, a.Page); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `DELETE FROM parts WHERE page_id=$1`, a.Page); err != nil {
			return err
		}
		if len(page.Faults) > 0 {
			if _, err := tx.Exec(ctx, `INSERT INTO fault_codes (tenant_id,document_id,page_id,code,meaning,probable_causes)
				SELECT $1,$2,$3,f.code,f.meaning,COALESCE(f.probable_causes,'{}')
				FROM jsonb_to_recordset($4::jsonb) AS f(code text,meaning text,probable_causes text[])`,
				a.Tenant, a.Document, a.Page, page.Faults); err != nil {
				return err
			}
		}
		if len(page.Parts) > 0 {
			if _, err := tx.Exec(ctx, `INSERT INTO parts (tenant_id,document_id,page_id,part_number,description)
				SELECT $1,$2,$3,p.part_number,p.description
				FROM jsonb_to_recordset($4::jsonb) AS p(part_number text,description text)`,
				a.Tenant, a.Document, a.Page, page.Parts); err != nil {
				return err
			}
		}
		if err := s.enqueue(ctx, tx, EmbedPage{Tenant: a.Tenant, Page: a.Page}); err != nil {
			return err
		}
		return s.enqueue(ctx, tx, FinishDocument{Tenant: a.Tenant, Document: a.Document})
	})
}

func (s *LibraryStore) FailPage(ctx context.Context, a ProcessPage, attempt int, reason string, final bool) error {
	return WithTenantTx(ctx, s.pool, a.Tenant, func(tx pgx.Tx) error {
		status := "pending"
		if final {
			status = "failed"
		}
		tag, err := tx.Exec(ctx, `UPDATE pages SET status=$1,last_error=$2,attempts=$3,updated_at=now()
			WHERE id=$4 AND document_id=$5 AND ingest_generation=$6 AND status='pending'`, status, reason, attempt, a.Page, a.Document, a.Generation)
		if err != nil || tag.RowsAffected() == 0 || !final {
			return err
		}
		return s.enqueue(ctx, tx, FinishDocument{Tenant: a.Tenant, Document: a.Document})
	})
}

func lockProcessingDocument(ctx context.Context, tx pgx.Tx, document string) error {
	return libraryError(tx.QueryRow(ctx, `SELECT id::text FROM documents WHERE id=$1 AND status='processing' FOR UPDATE`, document).Scan(new(string)))
}

func (s *LibraryStore) FinishIngest(ctx context.Context, a FinishDocument) error {
	return WithTenantTx(ctx, s.pool, a.Tenant, func(tx pgx.Tx) error {
		_, err := tx.Exec(ctx, `UPDATE documents d SET status=CASE WHEN EXISTS
			(SELECT 1 FROM pages p WHERE p.document_id=d.id AND p.status='failed') THEN 'ready_with_gaps' ELSE 'ready' END
			WHERE d.id=$1 AND d.status='processing' AND d.page_count IS NOT NULL AND NOT EXISTS
			(SELECT 1 FROM pages p WHERE p.document_id=d.id AND p.status='pending')`, a.Document)
		return err
	})
}

func (s *LibraryStore) TextForEmbedding(ctx context.Context, a EmbedPage) (string, error) {
	var text string
	err := WithTenantTx(ctx, s.pool, a.Tenant, func(tx pgx.Tx) error {
		return tx.QueryRow(ctx, `SELECT text FROM pages WHERE id=$1 AND status='done' AND embedding IS NULL`, a.Page).Scan(&text)
	})
	return text, libraryError(err)
}

func (s *LibraryStore) CompleteEmbedding(ctx context.Context, a EmbedPage, text string, vector []float32) error {
	return WithTenantTx(ctx, s.pool, a.Tenant, func(tx pgx.Tx) error {
		_, err := tx.Exec(ctx, `UPDATE pages SET embedding=$1::text::vector WHERE id=$2 AND status='done'
			AND embedding IS NULL AND text=$3`, pgvector.NewVector(vector).String(), a.Page, text)
		return err
	})
}

func (s *LibraryStore) RecordManualModelCall(ctx context.Context, tenant, purpose, model string, input, output, cacheRead, cacheWrite int, cost float64, ms int, stop, request string) error {
	return WithTenantTx(ctx, s.pool, tenant, func(tx pgx.Tx) error {
		_, err := tx.Exec(ctx, `INSERT INTO llm_calls (tenant_id,purpose,model,input_tokens,output_tokens,cache_read_tokens,
			cache_write_tokens,cost_usd,latency_ms,stop_reason,request_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
			tenant, purpose, model, input, output, cacheRead, cacheWrite, cost, ms, stop, request)
		return err
	})
}
