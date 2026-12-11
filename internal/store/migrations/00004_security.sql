-- +goose Up

-- ---------------------------------------------------------------------------
-- Version triggers
-- ---------------------------------------------------------------------------

CREATE TRIGGER users_touch BEFORE UPDATE ON users FOR EACH ROW EXECUTE FUNCTION touch_versioned_row();
CREATE TRIGGER sites_touch BEFORE UPDATE ON sites FOR EACH ROW EXECUTE FUNCTION touch_versioned_row();
CREATE TRIGGER assets_touch BEFORE UPDATE ON assets FOR EACH ROW EXECUTE FUNCTION touch_versioned_row();
CREATE TRIGGER documents_touch BEFORE UPDATE ON documents FOR EACH ROW EXECUTE FUNCTION touch_versioned_row();
CREATE TRIGGER jobs_touch BEFORE UPDATE ON jobs FOR EACH ROW EXECUTE FUNCTION touch_versioned_row();
CREATE TRIGGER fix_records_touch BEFORE UPDATE ON fix_records FOR EACH ROW EXECUTE FUNCTION touch_versioned_row();

-- ---------------------------------------------------------------------------
-- Row-level security
-- ---------------------------------------------------------------------------

-- +goose StatementBegin
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'users', 'auth_sessions', 'sites', 'assets', 'uploads', 'documents', 'document_models',
    'pages', 'fault_codes', 'parts', 'jobs', 'sessions', 'session_events', 'fix_records',
    'parts_used', 'refrigerant_log', 'callbacks', 'imports', 'exports', 'idempotency_keys',
    'llm_calls', 'audit_log']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I USING (tenant_id = current_tenant()) WITH CHECK (tenant_id = current_tenant())',
      t);
  END LOOP;
END
$$;
-- +goose StatementEnd

ALTER TABLE tenants ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_self ON tenants USING (id = current_tenant());

-- ---------------------------------------------------------------------------
-- Privileged functions (SECURITY DEFINER, owned by ductdelta_owner)
-- Each does one narrow thing the runtime role cannot do directly.
-- ---------------------------------------------------------------------------

-- Sign-in: find the active user for an email before the tenant is known.
-- +goose StatementBegin
CREATE FUNCTION find_sign_in_user(p_email citext)
RETURNS TABLE (user_id uuid, tenant_id uuid, role text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT u.id, u.tenant_id, u.role
  FROM users u JOIN tenants t ON t.id = u.tenant_id
  WHERE u.email = p_email AND u.active AND t.status = 'active'
$$;
-- +goose StatementEnd

-- Authentication: resolve a token hash to its live session before the tenant is known.
-- +goose StatementBegin
CREATE FUNCTION resolve_auth_session(p_token_hash bytea)
RETURNS TABLE (session_id uuid, user_id uuid, tenant_id uuid, role text, kind text, expires_at timestamptz, absolute_expires_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT s.id, u.id, u.tenant_id, u.role, s.kind, s.expires_at, s.absolute_expires_at
  FROM auth_sessions s JOIN users u ON u.tenant_id = s.tenant_id AND u.id = s.user_id
  JOIN tenants t ON t.id = u.tenant_id
  WHERE s.token_hash = p_token_hash AND s.revoked_at IS NULL
    AND s.expires_at > now() AND s.absolute_expires_at > now()
    AND u.active AND t.status = 'active'
$$;
-- +goose StatementEnd

-- Retention: delete audit entries older than two years (never newer).
-- +goose StatementBegin
CREATE FUNCTION purge_audit_log(p_before timestamptz)
RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  n bigint;
BEGIN
  IF p_before > now() - interval '2 years' THEN
    RAISE EXCEPTION 'audit entries are kept for two years';
  END IF;
  DELETE FROM audit_log WHERE at < p_before;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END
$$;
-- +goose StatementEnd

-- Retention: delete LLM cost logs older than 13 months (never newer).
-- +goose StatementBegin
CREATE FUNCTION purge_llm_calls(p_before timestamptz)
RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  n bigint;
BEGIN
  IF p_before > now() - interval '13 months' THEN
    RAISE EXCEPTION 'llm_calls entries are kept for 13 months';
  END IF;
  DELETE FROM llm_calls WHERE created_at < p_before;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END
$$;
-- +goose StatementEnd

-- Offboarding: hard-delete every row of a tenant already marked 'offboarding'.
-- Object storage is deleted separately by the worker before this runs.
-- +goose StatementBegin
CREATE FUNCTION delete_tenant(p_tenant uuid)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM tenants WHERE id = p_tenant AND status = 'offboarding') THEN
    RAISE EXCEPTION 'tenant % is not offboarding', p_tenant;
  END IF;
  DELETE FROM callbacks WHERE tenant_id = p_tenant;
  DELETE FROM refrigerant_log WHERE tenant_id = p_tenant;
  DELETE FROM parts_used WHERE tenant_id = p_tenant;
  DELETE FROM fix_records WHERE tenant_id = p_tenant;
  DELETE FROM llm_calls WHERE tenant_id = p_tenant;
  DELETE FROM session_events WHERE tenant_id = p_tenant;
  DELETE FROM sessions WHERE tenant_id = p_tenant;
  DELETE FROM jobs WHERE tenant_id = p_tenant;
  DELETE FROM documents WHERE tenant_id = p_tenant;  -- cascades to models, pages, fault codes, parts
  DELETE FROM imports WHERE tenant_id = p_tenant;
  DELETE FROM exports WHERE tenant_id = p_tenant;
  DELETE FROM uploads WHERE tenant_id = p_tenant;
  DELETE FROM assets WHERE tenant_id = p_tenant;
  DELETE FROM sites WHERE tenant_id = p_tenant;
  DELETE FROM idempotency_keys WHERE tenant_id = p_tenant;
  DELETE FROM audit_log WHERE tenant_id = p_tenant;
  DELETE FROM auth_sessions WHERE tenant_id = p_tenant;
  DELETE FROM auth_codes WHERE email IN (SELECT email FROM users WHERE tenant_id = p_tenant);
  DELETE FROM users WHERE tenant_id = p_tenant;
  DELETE FROM tenants WHERE id = p_tenant;
END
$$;
-- +goose StatementEnd

REVOKE ALL ON FUNCTION find_sign_in_user(citext), resolve_auth_session(bytea),
  purge_audit_log(timestamptz), purge_llm_calls(timestamptz), delete_tenant(uuid) FROM PUBLIC;

-- ---------------------------------------------------------------------------
-- Grants for the runtime role
-- ---------------------------------------------------------------------------

REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO ductdelta_app;

-- Mutable tenant tables.
GRANT SELECT, INSERT, UPDATE, DELETE ON
  users, auth_sessions, sites, assets, uploads, documents, document_models, pages,
  fault_codes, parts, jobs, sessions, fix_records, parts_used, refrigerant_log,
  callbacks, imports, exports, idempotency_keys
TO ductdelta_app;

-- Append-only and insert-only tables.
GRANT SELECT, INSERT ON session_events, audit_log, llm_calls TO ductdelta_app;

-- Sign-in codes (no tenant data).
GRANT SELECT, INSERT, UPDATE, DELETE ON auth_codes TO ductdelta_app;

-- Global catalogue: readable; new manufacturers and models may be added, not changed.
GRANT SELECT, INSERT ON manufacturers, equipment_models TO ductdelta_app;

-- Tenants: read your own row; creation happens through provisioning (owner role).
GRANT SELECT ON tenants TO ductdelta_app;

GRANT EXECUTE ON FUNCTION current_tenant(), find_sign_in_user(citext),
  resolve_auth_session(bytea), purge_audit_log(timestamptz), purge_llm_calls(timestamptz),
  delete_tenant(uuid)
TO ductdelta_app;

-- Separate operational schema for jobs. River applies its own migrations here.
CREATE SCHEMA river;
GRANT USAGE ON SCHEMA river TO ductdelta_app;
