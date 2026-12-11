-- +goose Up

-- A NULL checkpoint identifies an asset preview that used the old worker.
ALTER TABLE public.imports
  ADD COLUMN asset_preview_rows integer,
  ADD COLUMN asset_preview_completed boolean NOT NULL DEFAULT false,
  ADD CONSTRAINT imports_asset_preview_checkpoint CHECK (
    (asset_preview_rows IS NULL AND NOT asset_preview_completed)
    OR (asset_preview_rows IS NOT NULL AND kind = 'assets' AND mode = 'dry_run'
      AND asset_preview_rows = rows_processed AND asset_preview_completed = (status = 'done'))
  );

CREATE TABLE public.import_asset_preview_changes (
  tenant_id uuid NOT NULL,
  import_id uuid NOT NULL,
  external_ref text NOT NULL,
  manufacturer text NOT NULL,
  serial text,
  PRIMARY KEY (import_id, external_ref),
  FOREIGN KEY (tenant_id, import_id) REFERENCES public.imports (tenant_id, id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX import_asset_preview_serial ON public.import_asset_preview_changes
  (import_id, lower(manufacturer), serial) WHERE serial IS NOT NULL;
ALTER TABLE public.import_asset_preview_changes ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.import_asset_preview_changes
  USING (tenant_id = current_tenant()) WITH CHECK (tenant_id = current_tenant());
GRANT SELECT, INSERT, DELETE ON public.import_asset_preview_changes TO ductdelta_app;

-- +goose StatementBegin
CREATE FUNCTION public.clear_import_asset_preview() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  DELETE FROM public.import_asset_preview_changes WHERE import_id = NEW.id;
  RETURN NEW;
END;
$$;
-- +goose StatementEnd
CREATE TRIGGER clear_import_asset_preview AFTER UPDATE OF status ON public.imports
  FOR EACH ROW WHEN (NEW.asset_preview_rows IS NOT NULL AND NEW.status IN ('done', 'failed'))
  EXECUTE FUNCTION public.clear_import_asset_preview();

-- +goose StatementBegin
CREATE FUNCTION public.approved_import_digest(upload_tenant uuid, upload_key text, import_kind text) RETURNS bytea
LANGUAGE sql STABLE SET search_path = pg_catalog AS $$
  SELECT CASE WHEN i.kind <> 'assets' OR i.asset_preview_completed THEN i.source_sha256 END
  FROM public.imports i
  WHERE i.tenant_id = upload_tenant AND i.file_key = upload_key AND i.kind = import_kind
    AND i.mode = 'dry_run' AND i.status = 'done'
  ORDER BY i.finished_at DESC NULLS LAST, i.id DESC LIMIT 1
$$;
-- +goose StatementEnd
REVOKE ALL ON FUNCTION public.approved_import_digest(uuid, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.approved_import_digest(uuid, text, text) TO ductdelta_app;

-- Fence new applies from previous-version servers during a rolling deployment.
-- +goose StatementBegin
CREATE FUNCTION public.require_current_asset_preview() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE
  approved bytea := public.approved_import_digest(NEW.tenant_id, NEW.file_key, NEW.kind);
BEGIN
  IF approved IS NULL OR NEW.source_sha256 IS DISTINCT FROM approved THEN
    RAISE EXCEPTION 'Run a new dry run before applying this CSV'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'imports_asset_preview_required';
  END IF;
  RETURN NEW;
END;
$$;
-- +goose StatementEnd
CREATE TRIGGER require_current_asset_preview BEFORE INSERT ON public.imports
  FOR EACH ROW WHEN (NEW.kind = 'assets' AND NEW.mode = 'apply')
  EXECUTE FUNCTION public.require_current_asset_preview();
-- +goose Down
DROP TRIGGER require_current_asset_preview ON public.imports;
DROP FUNCTION public.require_current_asset_preview();
DROP FUNCTION public.approved_import_digest(uuid, text, text);
DROP TRIGGER clear_import_asset_preview ON public.imports;
DROP FUNCTION public.clear_import_asset_preview();
DROP TABLE public.import_asset_preview_changes;
ALTER TABLE public.imports
  DROP CONSTRAINT imports_asset_preview_checkpoint,
  DROP COLUMN asset_preview_completed,
  DROP COLUMN asset_preview_rows;
