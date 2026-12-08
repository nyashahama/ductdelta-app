-- +goose Up
-- Receipts survive primary data removal, including tenant offboarding.
CREATE TABLE source_archives (
  tenant_id uuid NOT NULL,
  source_key text NOT NULL,
  id uuid NOT NULL UNIQUE DEFAULT uuidv7(),
  requested_at timestamptz NOT NULL DEFAULT now(),
  attempted_at timestamptz,
  kind text NOT NULL CHECK (kind IN ('manual', 'photo')),
  content_type text NOT NULL,
  bytes bigint NOT NULL CHECK (bytes > 0),
  sha256 bytea CHECK (length(sha256) = 32),
  digest_observed boolean NOT NULL DEFAULT false,
  destination text,
  prior_destination text,  -- verified copy for an original previously authorized for purge
  verified_at timestamptz,
  released_at timestamptz,
  PRIMARY KEY (tenant_id, source_key),
  CHECK ((destination IS NULL) = (verified_at IS NULL)),
  CHECK (verified_at IS NULL OR sha256 IS NOT NULL),
  CHECK (prior_destination IS NULL OR sha256 IS NOT NULL),
  CHECK (released_at IS NULL OR verified_at IS NOT NULL),
  CHECK (NOT digest_observed OR kind = 'photo')
);
CREATE INDEX source_archives_pending ON source_archives (attempted_at NULLS FIRST, requested_at, id)
  WHERE verified_at IS NULL;
ALTER TABLE source_archives ENABLE ROW LEVEL SECURITY;
CREATE POLICY source_archives_backup_read ON source_archives FOR SELECT USING (current_user='ductdelta_backup');
CREATE POLICY source_archives_backup_attempt ON source_archives FOR UPDATE USING (current_user='ductdelta_backup');
REVOKE ALL ON source_archives FROM PUBLIC, ductdelta_app;

-- +goose StatementBegin
CREATE FUNCTION request_source_archive(p_tenant uuid, p_key text, p_release boolean DEFAULT false) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  ready boolean;
BEGIN
  IF session_user <> 'ductdelta_owner' AND public.current_tenant() IS DISTINCT FROM p_tenant THEN
    RAISE EXCEPTION 'source archive tenant scope mismatch';
  END IF;
  INSERT INTO public.source_archives AS a (tenant_id, source_key, kind, content_type, bytes, sha256)
    SELECT tenant_id, key, kind, content_type, bytes, sha256 FROM public.uploads
    WHERE tenant_id = p_tenant AND key = p_key AND kind IN ('manual', 'photo') AND purged_at IS NULL
  ON CONFLICT (tenant_id, source_key) DO UPDATE
    SET id=uuidv7(), requested_at=now(), attempted_at=NULL, kind=EXCLUDED.kind, content_type=EXCLUDED.content_type,
        bytes=EXCLUDED.bytes, sha256=EXCLUDED.sha256, destination=NULL, verified_at=NULL, released_at=NULL,
        prior_destination=CASE WHEN a.sha256=EXCLUDED.sha256 AND a.bytes=EXCLUDED.bytes
          AND (a.released_at IS NOT NULL OR a.prior_destination IS NOT NULL)
          THEN coalesce(a.destination,a.prior_destination) END
    WHERE a.requested_at <= clock_timestamp()-interval '120 hours'
       OR (a.sha256 IS NULL AND EXCLUDED.sha256 IS NOT NULL);
  SELECT EXISTS (
    SELECT FROM public.source_archives a JOIN public.uploads u ON (u.tenant_id,u.key)=(a.tenant_id,a.source_key)
    WHERE a.tenant_id=p_tenant AND a.source_key=p_key AND a.verified_at IS NOT NULL
      AND a.requested_at > clock_timestamp()-interval '120 hours'
      AND a.sha256=u.sha256 AND a.bytes=u.bytes
  ) INTO ready;
  IF ready AND p_release THEN
    UPDATE public.source_archives SET released_at=now()
      WHERE tenant_id=p_tenant AND source_key=p_key AND released_at IS NULL;
  END IF;
  RETURN ready;
END
$$;
-- +goose StatementEnd
REVOKE ALL ON FUNCTION request_source_archive(uuid,text,boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION request_source_archive(uuid,text,boolean) TO ductdelta_app;

-- +goose StatementBegin
CREATE FUNCTION verify_source_archive(p_id uuid, p_destination text, p_digest bytea, p_observed boolean) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  a public.source_archives%ROWTYPE;
BEGIN
  SELECT * INTO a FROM public.source_archives WHERE id=p_id FOR UPDATE;
  IF NOT FOUND OR a.requested_at <= now()-interval '120 hours' OR length(p_digest) IS DISTINCT FROM 32
    OR p_destination IS NULL OR p_destination = '' OR p_observed IS NULL THEN
    RETURN false;
  END IF;
  IF a.verified_at IS NOT NULL THEN
    RETURN a.destination=p_destination AND a.sha256=p_digest;
  END IF;
  IF a.sha256 IS NULL THEN
    IF NOT p_observed OR a.kind <> 'photo' THEN
      RETURN false;
    END IF;
    UPDATE public.uploads SET sha256=p_digest, media_verified_at=coalesce(media_verified_at,now())
      WHERE tenant_id=a.tenant_id AND key=a.source_key AND kind='photo' AND purged_at IS NULL
        AND bytes=a.bytes AND content_type=a.content_type AND (sha256 IS NULL OR sha256=p_digest);
    IF NOT FOUND THEN
      RETURN false;
    END IF;
  ELSIF p_observed OR a.sha256 <> p_digest THEN
    RETURN false;
  END IF;
  UPDATE public.source_archives
    SET destination=p_destination, sha256=p_digest, digest_observed=(a.digest_observed OR p_observed), verified_at=now()
    WHERE id=p_id;
  RETURN true;
END
$$;
-- +goose StatementEnd
REVOKE ALL ON FUNCTION verify_source_archive(uuid,text,bytea,boolean) FROM PUBLIC, ductdelta_app;

-- +goose StatementBegin
CREATE FUNCTION prune_source_archives() RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog AS $$
  DELETE FROM public.source_archives a WHERE a.requested_at <= now()-interval '840 hours'
  AND NOT EXISTS (SELECT FROM public.uploads u WHERE (u.tenant_id,u.key)=(a.tenant_id,a.source_key)
                  AND u.purged_at IS NULL);
$$;
-- +goose StatementEnd
REVOKE ALL ON FUNCTION prune_source_archives() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION prune_source_archives() TO ductdelta_app;
-- +goose Down
DROP FUNCTION prune_source_archives(), verify_source_archive(uuid,text,bytea,boolean), request_source_archive(uuid,text,boolean);
DROP TABLE source_archives;
