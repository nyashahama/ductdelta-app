-- +goose Up

ALTER TABLE exports ADD COLUMN final_offboarding boolean NOT NULL DEFAULT false;

-- The receipt survives tenant deletion. External references are opaque case IDs;
-- this table holds no tenant name, destination address, signed request or URL.
CREATE TABLE offboarding_receipts (
  tenant_id uuid PRIMARY KEY,
  request_ref text NOT NULL CHECK (request_ref ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$'),
  export_id uuid,
  archive_sha256 text CHECK (archive_sha256 ~ '^[0-9a-f]{64}$'),
  downloaded_at timestamptz,
  disposition text CHECK (disposition IN ('delivered', 'declined')),
  evidence_ref text CHECK (evidence_ref ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$'),
  recorded_at timestamptz,
  recorded_by name,
  finalized_at timestamptz,
  CHECK ((downloaded_at IS NULL) = (archive_sha256 IS NULL)),
  CHECK (downloaded_at IS NULL OR export_id IS NOT NULL),
  CHECK ((disposition IS NULL) = (recorded_at IS NULL)),
  CHECK ((disposition IS NULL) = (recorded_by IS NULL)),
  CHECK ((disposition IS NULL) = (evidence_ref IS NULL)),
  CHECK (disposition IS DISTINCT FROM 'delivered' OR downloaded_at IS NOT NULL),
  CHECK (finalized_at IS NULL OR disposition IS NOT NULL)
);
ALTER TABLE offboarding_receipts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE offboarding_receipts FROM PUBLIC, ductdelta_app;

-- +goose StatementBegin
CREATE FUNCTION prune_offboarding_receipts() RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  DELETE FROM public.offboarding_receipts WHERE finalized_at < now() - interval '2 years';
$$;
-- +goose StatementEnd
REVOKE ALL ON FUNCTION prune_offboarding_receipts() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION prune_offboarding_receipts() TO ductdelta_app;

ALTER FUNCTION public.delete_tenant(uuid) RENAME TO delete_offboarded_tenant_rows;

-- +goose StatementBegin
CREATE OR REPLACE FUNCTION delete_tenant(p_tenant uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  PERFORM id FROM public.tenants WHERE id = p_tenant AND status = 'offboarding' FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'tenant % is not offboarding', p_tenant;
  END IF;
  UPDATE public.offboarding_receipts SET finalized_at = now()
    WHERE tenant_id = p_tenant AND disposition IS NOT NULL AND finalized_at IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'tenant % is missing the final export disposition', p_tenant;
  END IF;
  PERFORM public.delete_offboarded_tenant_rows(p_tenant);
END
$$;
-- +goose StatementEnd
REVOKE ALL ON FUNCTION delete_tenant(uuid) FROM PUBLIC, ductdelta_app;
-- +goose Down
DROP FUNCTION delete_tenant(uuid);
ALTER FUNCTION public.delete_offboarded_tenant_rows(uuid) RENAME TO delete_tenant;
DROP FUNCTION prune_offboarding_receipts();
DROP TABLE offboarding_receipts;
ALTER TABLE exports DROP COLUMN final_offboarding;
