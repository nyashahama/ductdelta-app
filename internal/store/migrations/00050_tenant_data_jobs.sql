-- +goose Up

ALTER TABLE imports ADD COLUMN failure_reason text;
ALTER TABLE imports ADD COLUMN rows_processed integer NOT NULL DEFAULT 0 CHECK (rows_processed >= 0);
CREATE INDEX imports_tenant_created ON imports (tenant_id, created_at DESC, id DESC);
CREATE INDEX imports_matching_preview ON imports (tenant_id, file_key, kind)
  WHERE mode = 'dry_run' AND status = 'done';
CREATE UNIQUE INDEX exports_one_active ON exports (tenant_id) WHERE status IN ('queued', 'running');

-- +goose StatementBegin
CREATE FUNCTION due_export_tenants() RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT DISTINCT tenant_id FROM exports WHERE status = 'ready' AND expires_at <= now()
$$;
-- +goose StatementEnd
REVOKE ALL ON FUNCTION due_export_tenants() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION due_export_tenants() TO ductdelta_app;

ALTER TABLE imports ADD CONSTRAINT imports_tenant_id_unique UNIQUE (tenant_id, id);
CREATE TABLE import_rejections (
  tenant_id uuid NOT NULL,
  import_id uuid NOT NULL,
  row_number integer NOT NULL CHECK (row_number >= 2),
  fields text[] NOT NULL,
  reason text NOT NULL,
  PRIMARY KEY (import_id, row_number),
  FOREIGN KEY (tenant_id, import_id) REFERENCES imports (tenant_id, id) ON DELETE CASCADE
);
ALTER TABLE import_rejections ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON import_rejections
  USING (tenant_id = current_tenant()) WITH CHECK (tenant_id = current_tenant());
GRANT SELECT, INSERT, DELETE ON import_rejections TO ductdelta_app;
