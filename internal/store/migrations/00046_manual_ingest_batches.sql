-- +goose Up

ALTER TABLE documents ADD COLUMN ingest_uses_batch boolean NOT NULL DEFAULT false;

CREATE TABLE manual_batch_calls (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id uuid NOT NULL,
  document_id uuid NOT NULL,
  page_id uuid NOT NULL,
  generation integer NOT NULL CHECK (generation > 0),
  purpose text NOT NULL CHECK (purpose IN ('transcribe_page', 'classify_page', 'extract_page')),
  prompt jsonb NOT NULL,
  status text NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued', 'preparing', 'submitting', 'submitted', 'uncertain', 'ready', 'failed')),
  batch_group uuid,
  provider_id text,
  reservation_id uuid,
  output text,
  failure text,
  queued_after timestamptz NOT NULL DEFAULT now(),
  dispatched_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, page_id, generation, purpose),
  FOREIGN KEY (tenant_id, document_id, page_id) REFERENCES pages (tenant_id, document_id, id) ON DELETE CASCADE
);
CREATE INDEX manual_batches_ready_queue ON manual_batch_calls (tenant_id, queued_after, document_id) WHERE status='queued';
CREATE INDEX manual_batches_active ON manual_batch_calls (tenant_id, batch_group, updated_at)
  WHERE status IN ('preparing', 'submitting', 'submitted', 'uncertain');
ALTER TABLE manual_batch_calls ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON manual_batch_calls
  USING (tenant_id = current_tenant()) WITH CHECK (tenant_id = current_tenant());
GRANT SELECT, INSERT, UPDATE, DELETE ON manual_batch_calls TO ductdelta_app;

-- +goose StatementBegin
CREATE FUNCTION due_manual_batch_tenants() RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT DISTINCT calls.tenant_id
  FROM manual_batch_calls calls JOIN tenants ON tenants.id=calls.tenant_id
  WHERE tenants.status='active' AND (
    (calls.status='queued' AND calls.queued_after<=now()) OR
    (calls.status='submitted' AND calls.updated_at<=now()-interval '10 seconds') OR
    (calls.status IN ('uncertain','submitting','preparing') AND calls.updated_at<=now()-interval '60 seconds')
  )
$$;
-- +goose StatementEnd
REVOKE ALL ON FUNCTION due_manual_batch_tenants() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION due_manual_batch_tenants() TO ductdelta_app;
