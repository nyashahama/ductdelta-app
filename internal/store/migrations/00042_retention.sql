-- +goose Up
-- A worker commits the withdrawal before deleting the object. An interrupted
-- deletion remains discoverable even when the next attempt runs on another host.
ALTER TABLE uploads ADD COLUMN purge_reason text CHECK
  (purge_reason IS NULL OR (purge_reason IN ('unreferenced','audio') AND purged_at IS NOT NULL));
CREATE INDEX uploads_pending_delete ON uploads (tenant_id,created_at) WHERE purge_reason IS NOT NULL;

CREATE FUNCTION due_upload_tenants(reason text) RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT DISTINCT u.tenant_id FROM public.uploads u JOIN public.tenants t ON t.id=u.tenant_id
 WHERE t.status='active' AND (u.purge_reason=reason OR (u.purged_at IS NULL AND
 ((reason='unreferenced' AND u.referenced_at IS NULL AND u.created_at < now()-interval '24 hours') OR
 (reason='audio' AND u.kind='audio' AND u.created_at < now()-interval '90 days')))) ORDER BY u.tenant_id
$$;

-- +goose StatementBegin
CREATE FUNCTION cleanup_expired_auth() RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 DELETE FROM public.auth_codes WHERE created_at < now()-interval '24 hours';
 DELETE FROM public.auth_sessions WHERE expires_at < now()-interval '30 days' OR revoked_at < now()-interval '30 days';
 DELETE FROM public.idempotency_keys WHERE created_at < now()-interval '30 days';
END $$;
-- +goose StatementEnd

CREATE FUNCTION anonymize_inactive_users() RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog AS $$
 WITH changed AS (
   UPDATE public.users SET name='Former User',email='deleted-'||id||'@anonymized.invalid',anonymized_at=now()
   WHERE NOT active AND anonymized_at IS NULL AND deactivated_at < now()-interval '30 days'
   RETURNING tenant_id,id
 ) INSERT INTO public.audit_log(tenant_id,action,subject_type,subject_id)
 SELECT tenant_id,'user_anonymized','user',id FROM changed
$$;
REVOKE ALL ON FUNCTION due_upload_tenants(text),cleanup_expired_auth(),anonymize_inactive_users() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION due_upload_tenants(text),cleanup_expired_auth(),anonymize_inactive_users() TO ductdelta_app;

-- +goose Down
DROP FUNCTION anonymize_inactive_users(),cleanup_expired_auth(),due_upload_tenants(text);
DROP INDEX uploads_pending_delete;
ALTER TABLE uploads DROP COLUMN purge_reason;
