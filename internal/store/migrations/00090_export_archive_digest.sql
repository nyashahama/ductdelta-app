-- +goose Up
ALTER TABLE exports ADD COLUMN archive_sha256 bytea CHECK (octet_length(archive_sha256) = 32);
-- Existing ready archives have no producer digest. A fresh final export must have one.
ALTER TABLE exports ADD CONSTRAINT final_export_published_digest
  CHECK (NOT final_offboarding OR status <> 'ready' OR archive_sha256 IS NOT NULL) NOT VALID;

-- Keep the opaque historical evidence, but withdraw its authority to purge an
-- offboarding tenant until the owner receives a verified package or declines.
ALTER TABLE offboarding_receipts ADD COLUMN legacy_handoff jsonb;
UPDATE offboarding_receipts r SET
  legacy_handoff = jsonb_strip_nulls(jsonb_build_object(
    'export_id', r.export_id, 'archive_sha256', r.archive_sha256, 'downloaded_at', r.downloaded_at,
    'disposition', r.disposition, 'evidence_ref', r.evidence_ref, 'recorded_at', r.recorded_at, 'recorded_by', r.recorded_by)),
  export_id = NULL, archive_sha256 = NULL, downloaded_at = NULL, disposition = NULL,
  evidence_ref = NULL, recorded_at = NULL, recorded_by = NULL
WHERE finalized_at IS NULL AND disposition IS DISTINCT FROM 'declined' AND downloaded_at IS NOT NULL;

-- +goose StatementBegin
CREATE FUNCTION guard_export_archive_digest() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF OLD.archive_sha256 IS DISTINCT FROM NEW.archive_sha256
     AND (OLD.archive_sha256 IS NOT NULL OR OLD.status <> 'running' OR NEW.status <> 'ready') THEN
    RAISE EXCEPTION 'the export digest can only be set when publishing the archive' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
-- +goose StatementEnd
REVOKE ALL ON FUNCTION guard_export_archive_digest() FROM PUBLIC;
CREATE TRIGGER guard_export_archive_digest BEFORE UPDATE OF archive_sha256 ON exports
  FOR EACH ROW EXECUTE FUNCTION guard_export_archive_digest();

-- Only the owner can inspect receipts. The export row and its digest survive
-- expiry so the operator can record a verified transfer after its URL expires.
-- +goose StatementBegin
CREATE FUNCTION offboarding_archive_matches(p_tenant uuid, p_export uuid, p_sha256 text) RETURNS boolean
LANGUAGE sql SET search_path = public, pg_temp AS $$
  SELECT EXISTS (SELECT FROM exports WHERE tenant_id=p_tenant AND id=p_export
    AND final_offboarding AND encode(archive_sha256,'hex')=p_sha256 FOR SHARE)
$$;
-- +goose StatementEnd
REVOKE ALL ON FUNCTION offboarding_archive_matches(uuid,uuid,text) FROM PUBLIC, ductdelta_app;

-- Cover older owner binaries as well as the direct delete_tenant() entry point,
-- which sets finalized_at before deleting the tenant's export row.
-- +goose StatementBegin
CREATE FUNCTION verify_offboarding_archive_receipt() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND OLD.finalized_at IS NOT NULL THEN
    RETURN NEW;
  END IF;
  IF NEW.downloaded_at IS NOT NULL AND NEW.disposition IS DISTINCT FROM 'declined'
     AND NOT offboarding_archive_matches(NEW.tenant_id, NEW.export_id, NEW.archive_sha256) THEN
    RAISE EXCEPTION 'the downloaded archive differs from the final export' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
-- +goose StatementEnd
REVOKE ALL ON FUNCTION verify_offboarding_archive_receipt() FROM PUBLIC;
CREATE TRIGGER verify_offboarding_archive_receipt BEFORE INSERT OR UPDATE ON offboarding_receipts
  FOR EACH ROW EXECUTE FUNCTION verify_offboarding_archive_receipt();
-- +goose Down
-- A rolled-back application keeps the expanded schema. A manual down must not
-- discard the historical owner evidence saved during the upgrade.
-- +goose StatementBegin
DO $$ BEGIN
  IF EXISTS (SELECT FROM offboarding_receipts WHERE legacy_handoff IS NOT NULL) THEN
    RAISE EXCEPTION 'retained legacy offboarding evidence prevents this downgrade';
  END IF;
END $$;
-- +goose StatementEnd
DROP TRIGGER verify_offboarding_archive_receipt ON offboarding_receipts;
DROP FUNCTION verify_offboarding_archive_receipt();
DROP FUNCTION offboarding_archive_matches(uuid,uuid,text);
DROP TRIGGER guard_export_archive_digest ON exports;
DROP FUNCTION guard_export_archive_digest();
ALTER TABLE offboarding_receipts DROP COLUMN legacy_handoff;
ALTER TABLE exports DROP CONSTRAINT final_export_published_digest, DROP COLUMN archive_sha256;
