-- Assertions about design/schema.sql. Run by design/tools/check-schema.sh after
-- the schema is applied. Fixtures are created as the owner; every assertion runs
-- as the runtime role ductdelta_app, the way the server and worker connect.
-- Each check raises an exception on failure, which stops the run.

\set ON_ERROR_STOP on
\set QUIET on

-- ---------------------------------------------------------------------------
-- Fixtures (owner): tenants A and B, each with a user, site, asset, job, session.
-- ---------------------------------------------------------------------------

INSERT INTO tenants (id, name) VALUES
  ('0190a000-0000-7000-8000-00000000000a', 'Tenant A'),
  ('0190a000-0000-7000-8000-00000000000b', 'Tenant B');

INSERT INTO users (id, tenant_id, email, name, role) VALUES
  ('0190a000-0000-7000-8000-0000000000a1', '0190a000-0000-7000-8000-00000000000a', 'tech@a.test', 'A Tech', 'tech'),
  ('0190a000-0000-7000-8000-0000000000b1', '0190a000-0000-7000-8000-00000000000b', 'tech@b.test', 'B Tech', 'tech');

INSERT INTO sites (id, tenant_id, name) VALUES
  ('0190a000-0000-7000-8000-0000000000a2', '0190a000-0000-7000-8000-00000000000a', 'A Site'),
  ('0190a000-0000-7000-8000-0000000000b2', '0190a000-0000-7000-8000-00000000000b', 'B Site');

INSERT INTO assets (id, tenant_id, site_id, manufacturer_text, model_text, serial) VALUES
  ('0190a000-0000-7000-8000-0000000000a3', '0190a000-0000-7000-8000-00000000000a',
   '0190a000-0000-7000-8000-0000000000a2', 'Carrier', '48TCED08', 'S-A-1'),
  ('0190a000-0000-7000-8000-0000000000b3', '0190a000-0000-7000-8000-00000000000b',
   '0190a000-0000-7000-8000-0000000000b2', 'Trane', 'YSC060', 'S-B-1');

INSERT INTO jobs (id, tenant_id, asset_id, assigned_to, created_by, reported_fault) VALUES
  ('0190a000-0000-7000-8000-0000000000a4', '0190a000-0000-7000-8000-00000000000a',
   '0190a000-0000-7000-8000-0000000000a3', '0190a000-0000-7000-8000-0000000000a1',
   '0190a000-0000-7000-8000-0000000000a1', 'No cooling'),
  ('0190a000-0000-7000-8000-0000000000b4', '0190a000-0000-7000-8000-00000000000b',
   '0190a000-0000-7000-8000-0000000000b3', '0190a000-0000-7000-8000-0000000000b1',
   '0190a000-0000-7000-8000-0000000000b1', 'No heat');

INSERT INTO sessions (id, tenant_id, job_id, started_by) VALUES
  ('0190a000-0000-7000-8000-0000000000a5', '0190a000-0000-7000-8000-00000000000a',
   '0190a000-0000-7000-8000-0000000000a4', '0190a000-0000-7000-8000-0000000000a1');

INSERT INTO session_events (id, tenant_id, session_id, seq, actor, actor_user_id, kind, payload) VALUES
  ('0190a000-0000-7000-8000-0000000000a6', '0190a000-0000-7000-8000-00000000000a',
   '0190a000-0000-7000-8000-0000000000a5', 1, 'tech', '0190a000-0000-7000-8000-0000000000a1',
   'symptom', '{"v": 1, "text": "Fan runs, no cooling"}');

INSERT INTO audit_log (tenant_id, action, subject_type) VALUES
  ('0190a000-0000-7000-8000-00000000000a', 'test.fixture', 'job');

INSERT INTO auth_sessions (tenant_id, user_id, token_hash, kind, expires_at) VALUES
  ('0190a000-0000-7000-8000-00000000000a', '0190a000-0000-7000-8000-0000000000a1',
   '\x01', 'bearer', now() + interval '1 day');

-- ---------------------------------------------------------------------------
-- Assertions (runtime role)
-- ---------------------------------------------------------------------------

SET ROLE ductdelta_app;

-- 1. With no tenant set, tenant data is invisible (fails closed).
DO $$ BEGIN
  IF (SELECT count(*) FROM jobs) <> 0 OR (SELECT count(*) FROM users) <> 0 OR (SELECT count(*) FROM tenants) <> 0 THEN
    RAISE EXCEPTION '1: tenant rows visible without app.tenant_id';
  END IF;
END $$;

-- 2. Sign-in and session lookup work before the tenant is known.
DO $$ BEGIN
  IF (SELECT tenant_id FROM find_sign_in_user('TECH@A.TEST')) <> '0190a000-0000-7000-8000-00000000000a' THEN
    RAISE EXCEPTION '2: find_sign_in_user did not find the user (case-insensitive email)';
  END IF;
  IF (SELECT user_id FROM resolve_auth_session('\x01')) <> '0190a000-0000-7000-8000-0000000000a1' THEN
    RAISE EXCEPTION '2: resolve_auth_session did not resolve the token';
  END IF;
  IF EXISTS (SELECT 1 FROM resolve_auth_session('\x02')) THEN
    RAISE EXCEPTION '2: an unknown token resolved';
  END IF;
END $$;

BEGIN;
SELECT set_config('app.tenant_id', '0190a000-0000-7000-8000-00000000000a', true) \gset

-- 3. Tenant A sees only its own rows.
DO $$ BEGIN
  IF (SELECT count(*) FROM jobs) <> 1 OR (SELECT count(*) FROM assets) <> 1 OR (SELECT count(*) FROM tenants) <> 1 THEN
    RAISE EXCEPTION '3: tenant A sees rows of other tenants';
  END IF;
  IF EXISTS (SELECT 1 FROM jobs WHERE id = '0190a000-0000-7000-8000-0000000000b4') THEN
    RAISE EXCEPTION '3: tenant A can read tenant B job';
  END IF;
END $$;

-- 4. Tenant A cannot write rows for tenant B.
DO $$ BEGIN
  INSERT INTO sites (id, tenant_id, name)
  VALUES ('0190a000-0000-7000-8000-0000000000c1', '0190a000-0000-7000-8000-00000000000b', 'Sneaky');
  RAISE EXCEPTION '4: insert for another tenant succeeded';
EXCEPTION WHEN insufficient_privilege THEN NULL;
END $$;

-- 5. Tenant A cannot reference tenant B's records.
DO $$ BEGIN
  INSERT INTO jobs (id, tenant_id, asset_id, created_by)
  VALUES ('0190a000-0000-7000-8000-0000000000c2', '0190a000-0000-7000-8000-00000000000a',
          '0190a000-0000-7000-8000-0000000000b3', '0190a000-0000-7000-8000-0000000000a1');
  RAISE EXCEPTION '5: job referencing another tenant''s asset was accepted';
EXCEPTION WHEN foreign_key_violation THEN NULL;
END $$;

-- 6. Tenant A cannot update tenant B's rows (they are invisible, so nothing changes).
DO $$
DECLARE n int;
BEGIN
  UPDATE jobs SET reported_fault = 'x' WHERE id = '0190a000-0000-7000-8000-0000000000b4';
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n <> 0 THEN RAISE EXCEPTION '6: updated another tenant''s job'; END IF;
END $$;

-- 7. Session events are append-only.
DO $$ BEGIN
  UPDATE session_events SET payload = '{"v": 1}';
  RAISE EXCEPTION '7: session_events UPDATE allowed';
EXCEPTION WHEN insufficient_privilege THEN NULL;
END $$;
DO $$ BEGIN
  DELETE FROM session_events;
  RAISE EXCEPTION '7: session_events DELETE allowed';
EXCEPTION WHEN insufficient_privilege THEN NULL;
END $$;

-- 8. The audit log is append-only.
DO $$ BEGIN
  DELETE FROM audit_log;
  RAISE EXCEPTION '8: audit_log DELETE allowed';
EXCEPTION WHEN insufficient_privilege THEN NULL;
END $$;

-- 9. Event payloads carry a version and kinds are constrained.
DO $$ BEGIN
  INSERT INTO session_events (id, tenant_id, session_id, seq, actor, kind, payload)
  VALUES ('0190a000-0000-7000-8000-0000000000c3', '0190a000-0000-7000-8000-00000000000a',
          '0190a000-0000-7000-8000-0000000000a5', 2, 'brain', 'step_card', '{"kind": "test"}');
  RAISE EXCEPTION '9: payload without v accepted';
EXCEPTION WHEN check_violation THEN NULL;
END $$;
DO $$ BEGIN
  INSERT INTO session_events (id, tenant_id, session_id, seq, actor, kind, payload)
  VALUES ('0190a000-0000-7000-8000-0000000000c4', '0190a000-0000-7000-8000-00000000000a',
          '0190a000-0000-7000-8000-0000000000a5', 2, 'brain', 'telepathy', '{"v": 1}');
  RAISE EXCEPTION '9: unknown event kind accepted';
EXCEPTION WHEN check_violation THEN NULL;
END $$;

-- 10. A sequence number is used once per session.
DO $$ BEGIN
  INSERT INTO session_events (id, tenant_id, session_id, seq, actor, kind, payload)
  VALUES ('0190a000-0000-7000-8000-0000000000c5', '0190a000-0000-7000-8000-00000000000a',
          '0190a000-0000-7000-8000-0000000000a5', 1, 'brain', 'note', '{"v": 1}');
  RAISE EXCEPTION '10: duplicate seq accepted';
EXCEPTION WHEN unique_violation THEN NULL;
END $$;

-- 11. Only one open session per job.
DO $$ BEGIN
  INSERT INTO sessions (id, tenant_id, job_id, started_by)
  VALUES ('0190a000-0000-7000-8000-0000000000c6', '0190a000-0000-7000-8000-00000000000a',
          '0190a000-0000-7000-8000-0000000000a4', '0190a000-0000-7000-8000-0000000000a1');
  RAISE EXCEPTION '11: second open session on a job accepted';
EXCEPTION WHEN unique_violation THEN NULL;
END $$;

-- 12. Versions advance on every update.
DO $$
DECLARE v int;
BEGIN
  UPDATE assets SET refrigerant = 'R-410A' WHERE id = '0190a000-0000-7000-8000-0000000000a3' RETURNING version INTO v;
  IF v <> 2 THEN RAISE EXCEPTION '12: version is %, want 2', v; END IF;
END $$;

-- 13. Duplicate serials are rejected per manufacturer within a tenant.
DO $$ BEGIN
  INSERT INTO assets (id, tenant_id, site_id, manufacturer_text, model_text, serial)
  VALUES ('0190a000-0000-7000-8000-0000000000c7', '0190a000-0000-7000-8000-00000000000a',
          '0190a000-0000-7000-8000-0000000000a2', 'CARRIER', '48TCED08', 'S-A-1');
  RAISE EXCEPTION '13: duplicate serial accepted';
EXCEPTION WHEN unique_violation THEN NULL;
END $$;

-- 14. Upload keys must sit under the tenant's prefix.
DO $$ BEGIN
  INSERT INTO uploads (key, tenant_id, kind, content_type, bytes, uploaded_by)
  VALUES ('t/0190a000-0000-7000-8000-00000000000b/x.jpg', '0190a000-0000-7000-8000-00000000000a',
          'photo', 'image/jpeg', 10, '0190a000-0000-7000-8000-0000000000a1');
  RAISE EXCEPTION '14: upload key outside the tenant prefix accepted';
EXCEPTION WHEN check_violation THEN NULL;
END $$;

-- 15. Closed jobs need a close time.
DO $$ BEGIN
  UPDATE jobs SET status = 'closed' WHERE id = '0190a000-0000-7000-8000-0000000000a4';
  RAISE EXCEPTION '15: closed job without closed_at accepted';
EXCEPTION WHEN check_violation THEN NULL;
END $$;

-- 16. The runtime role cannot change tenants.
DO $$ BEGIN
  UPDATE tenants SET name = 'x';
  RAISE EXCEPTION '16: tenants UPDATE allowed';
EXCEPTION WHEN insufficient_privilege THEN NULL;
END $$;

-- 17. Recent audit entries cannot be purged.
DO $$ BEGIN
  PERFORM purge_audit_log(now());
  RAISE EXCEPTION '17: recent audit entries purged';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM LIKE '17:%' THEN RAISE; END IF;
END $$;

-- 18. An active tenant cannot be deleted.
DO $$ BEGIN
  PERFORM delete_tenant('0190a000-0000-7000-8000-00000000000b');
  RAISE EXCEPTION '18: active tenant deleted';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM LIKE '18:%' THEN RAISE; END IF;
END $$;

COMMIT;

-- 19. A tenant marked for offboarding is deleted completely.
RESET ROLE;
UPDATE tenants SET status = 'offboarding' WHERE id = '0190a000-0000-7000-8000-00000000000b';
SET ROLE ductdelta_app;
SELECT delete_tenant('0190a000-0000-7000-8000-00000000000b') \gset
RESET ROLE;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM tenants WHERE id = '0190a000-0000-7000-8000-00000000000b')
     OR EXISTS (SELECT 1 FROM jobs WHERE tenant_id = '0190a000-0000-7000-8000-00000000000b')
     OR EXISTS (SELECT 1 FROM users WHERE tenant_id = '0190a000-0000-7000-8000-00000000000b') THEN
    RAISE EXCEPTION '19: offboarded tenant rows remain';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM tenants WHERE id = '0190a000-0000-7000-8000-00000000000a') THEN
    RAISE EXCEPTION '19: deleting tenant B removed tenant A';
  END IF;
END $$;

-- 20. Every tenant-owned table has row-level security enabled.
DO $$
DECLARE missing text;
BEGIN
  SELECT string_agg(c.relname, ', ') INTO missing
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
  JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'tenant_id'
  WHERE n.nspname = 'public' AND c.relkind = 'r' AND NOT c.relrowsecurity;
  IF missing IS NOT NULL THEN RAISE EXCEPTION '20: RLS missing on %', missing; END IF;
END $$;

\echo 'schema checks passed (20 groups)'
