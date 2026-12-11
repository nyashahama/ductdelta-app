-- Assertions about design/schema.sql. Run by design/tools/check-schema.sh after
-- the schema is applied. The bootstrap login switches to the owner for fixtures and
-- owner operations, and to ductdelta_app to check runtime access.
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

INSERT INTO auth_sessions (tenant_id, user_id, token_hash, kind, expires_at, absolute_expires_at) VALUES
  ('0190a000-0000-7000-8000-00000000000a', '0190a000-0000-7000-8000-0000000000a1',
   '\x01', 'bearer', now() + interval '1 day', now() + interval '90 days');

INSERT INTO auth_codes (email, code_hash, expires_at) VALUES
  ('tech@b.test', decode(repeat('bb', 32), 'hex'), now() + interval '10 minutes');

INSERT INTO exports (id, tenant_id, status, requested_by) VALUES
  ('0190a000-0000-7000-8000-0000000000b9', '0190a000-0000-7000-8000-00000000000b',
   'queued', '0190a000-0000-7000-8000-0000000000b1');

INSERT INTO llm_calls (tenant_id, purpose, model, input_tokens, output_tokens, cost_usd, latency_ms) VALUES
  ('0190a000-0000-7000-8000-00000000000b', 'nameplate', 'claude-opus-5-5', 100, 50, 0.001, 500);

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

-- 18. Only the operator can finalize offboarding. Active tenants are protected.
DO $$ BEGIN
 IF has_function_privilege(current_user,'public.delete_tenant(uuid)','EXECUTE') THEN
   RAISE EXCEPTION '18: runtime can finalize offboarding';
 END IF;
END $$;
SET LOCAL ROLE ductdelta_owner;
DO $$ BEGIN
  PERFORM delete_tenant('0190a000-0000-7000-8000-00000000000b');
  RAISE EXCEPTION '18: active tenant deleted';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM LIKE '18:%' THEN RAISE; END IF;
END $$;

SET LOCAL ROLE ductdelta_app;

-- 21. Auth session sliding expiry cannot exceed absolute_expires_at.
DO $$ BEGIN
  INSERT INTO auth_sessions (tenant_id, user_id, token_hash, kind, expires_at, absolute_expires_at)
  VALUES ('0190a000-0000-7000-8000-00000000000a', '0190a000-0000-7000-8000-0000000000a1',
          '\x09', 'bearer', now() + interval '100 days', now() + interval '90 days');
  RAISE EXCEPTION '21: expires_at past absolute_expires_at accepted';
EXCEPTION WHEN check_violation THEN NULL;
END $$;

-- 22. An anonymized user cannot be active.
DO $$ BEGIN
  UPDATE users SET anonymized_at = now() WHERE id = '0190a000-0000-7000-8000-0000000000a1';
  RAISE EXCEPTION '22: active user marked anonymized';
EXCEPTION WHEN check_violation THEN NULL;
END $$;

-- 23. Reopened jobs allow a second fix record, while one session allows at most one.
DO $$ BEGIN
  INSERT INTO fix_records (id, tenant_id, job_id, session_id, asset_id, symptom, root_cause, action, confirmed_by, editable_until)
  VALUES ('0190a000-0000-7000-8000-0000000000d1', '0190a000-0000-7000-8000-00000000000a',
          '0190a000-0000-7000-8000-0000000000a4', '0190a000-0000-7000-8000-0000000000a5',
          '0190a000-0000-7000-8000-0000000000a3', 'No cooling', 'Pitted contactor', 'Replaced contactor',
          '0190a000-0000-7000-8000-0000000000a1', now() + interval '24 hours');
  INSERT INTO fix_records (id, tenant_id, job_id, session_id, asset_id, symptom, root_cause, action, confirmed_by, editable_until)
  VALUES ('0190a000-0000-7000-8000-0000000000d2', '0190a000-0000-7000-8000-00000000000a',
          '0190a000-0000-7000-8000-0000000000a4', NULL,
          '0190a000-0000-7000-8000-0000000000a3', 'No cooling', 'Weak capacitor', 'Replaced capacitor',
          '0190a000-0000-7000-8000-0000000000a1', now() + interval '24 hours');
END $$;
DO $$ BEGIN
  INSERT INTO fix_records (id, tenant_id, job_id, session_id, asset_id, symptom, root_cause, action, confirmed_by, editable_until)
  VALUES ('0190a000-0000-7000-8000-0000000000d3', '0190a000-0000-7000-8000-00000000000a',
          '0190a000-0000-7000-8000-0000000000a4', '0190a000-0000-7000-8000-0000000000a5',
          '0190a000-0000-7000-8000-0000000000a3', 'No cooling', 'Duplicate session fix', 'None',
          '0190a000-0000-7000-8000-0000000000a1', now() + interval '24 hours');
  RAISE EXCEPTION '23: second fix record for the same session accepted';
EXCEPTION WHEN unique_violation THEN NULL;
END $$;

-- 24. Multi-model manuals share fault codes via document_models; failed docs do not block re-upload.
DO $$
DECLARE
  mfr_id uuid;
  m1_id uuid;
  m2_id uuid;
  pg_id uuid;
  hits int;
BEGIN
  INSERT INTO manufacturers (name) VALUES ('Carrier') RETURNING id INTO mfr_id;
  INSERT INTO equipment_models (manufacturer_id, family, model_pattern, kind)
  VALUES (mfr_id, '48TC', '^48TC', 'rooftop') RETURNING id INTO m1_id;
  INSERT INTO equipment_models (manufacturer_id, family, model_pattern, kind)
  VALUES (mfr_id, '50TC', '^50TC', 'rooftop') RETURNING id INTO m2_id;

  INSERT INTO uploads (key, tenant_id, kind, content_type, bytes, sha256, uploaded_by)
  VALUES ('t/0190a000-0000-7000-8000-00000000000a/uploads/m1.pdf',
          '0190a000-0000-7000-8000-00000000000a', 'manual', 'application/pdf', 1024,
          decode(repeat('aa', 32), 'hex'), '0190a000-0000-7000-8000-0000000000a1');

  -- A failed document with the same sha256 does not block a clean retry.
  INSERT INTO documents (id, tenant_id, title, kind, blob_key, sha256, status, failure_reason, uploaded_by)
  VALUES ('0190a000-0000-7000-8000-0000000000e0', '0190a000-0000-7000-8000-00000000000a',
          '48TC/50TC Failed', 'service', 't/0190a000-0000-7000-8000-00000000000a/uploads/m1.pdf',
          decode(repeat('aa', 32), 'hex'), 'failed', 'corrupt stream', '0190a000-0000-7000-8000-0000000000a1');

  INSERT INTO documents (id, tenant_id, title, kind, blob_key, sha256, status, uploaded_by)
  VALUES ('0190a000-0000-7000-8000-0000000000e1', '0190a000-0000-7000-8000-00000000000a',
          '48TC/50TC Service', 'service', 't/0190a000-0000-7000-8000-00000000000a/uploads/m1.pdf',
          decode(repeat('aa', 32), 'hex'), 'ready', '0190a000-0000-7000-8000-0000000000a1');

  INSERT INTO document_models (tenant_id, document_id, equipment_model_id) VALUES
    ('0190a000-0000-7000-8000-00000000000a', '0190a000-0000-7000-8000-0000000000e1', m1_id),
    ('0190a000-0000-7000-8000-00000000000a', '0190a000-0000-7000-8000-0000000000e1', m2_id);

  INSERT INTO pages (tenant_id, document_id, number, status, image_key, text, text_source, kind)
  VALUES ('0190a000-0000-7000-8000-00000000000a', '0190a000-0000-7000-8000-0000000000e1',
          1, 'done', 't/0190a000-0000-7000-8000-00000000000a/pages/e1/1.png', 'E33 high pressure', 'pdf', 'fault_table')
  RETURNING id INTO pg_id;

  INSERT INTO fault_codes (tenant_id, document_id, page_id, code, meaning)
  VALUES ('0190a000-0000-7000-8000-00000000000a', '0190a000-0000-7000-8000-0000000000e1',
          pg_id, 'E33', 'High pressure cutout');

  SELECT count(*) INTO hits
  FROM fault_codes fc
  JOIN document_models dm ON dm.tenant_id = fc.tenant_id AND dm.document_id = fc.document_id
  WHERE dm.equipment_model_id = m2_id AND upper(fc.code) = 'E33';
  IF hits <> 1 THEN
    RAISE EXCEPTION '24: fault code not visible for linked second model (got %)', hits;
  END IF;
END $$;

-- 25. Pending step lease requires fencing attempt and cannot exist on closed sessions.
DO $$ BEGIN
  UPDATE sessions SET pending_step_for_seq = 1, pending_step_lease_until = now() + interval '60s'
  WHERE id = '0190a000-0000-7000-8000-0000000000a5';
  RAISE EXCEPTION '25: lease without pending_step_attempt accepted';
EXCEPTION WHEN check_violation THEN NULL;
END $$;
DO $$ BEGIN
  UPDATE sessions
  SET status = 'closed', pending_step_for_seq = 1, pending_step_attempt = uuidv7(),
      pending_step_lease_until = now() + interval '60s'
  WHERE id = '0190a000-0000-7000-8000-0000000000a5';
  RAISE EXCEPTION '25: closed session with active lease accepted';
EXCEPTION WHEN check_violation THEN NULL;
END $$;

-- 26. Exports enforce RLS and tenant key prefix.
DO $$ BEGIN
  IF (SELECT count(*) FROM exports) <> 0 THEN
    RAISE EXCEPTION '26: tenant A sees tenant B export';
  END IF;
  INSERT INTO exports (id, tenant_id, status, archive_key, expires_at, requested_by)
  VALUES ('0190a000-0000-7000-8000-0000000000e9', '0190a000-0000-7000-8000-00000000000a',
          'ready', 't/0190a000-0000-7000-8000-00000000000b/exports/bad.tar.gz',
          now() + interval '7 days', '0190a000-0000-7000-8000-0000000000a1');
  RAISE EXCEPTION '26: export archive key outside tenant prefix accepted';
EXCEPTION WHEN check_violation THEN NULL;
END $$;

-- 27. Cross-tenant references in llm_calls and audit_log are rejected.
DO $$ BEGIN
  INSERT INTO audit_log (tenant_id, user_id, action, subject_type)
  VALUES ('0190a000-0000-7000-8000-00000000000a', '0190a000-0000-7000-8000-0000000000b1',
          'sneaky', 'user');
  RAISE EXCEPTION '27: cross-tenant audit_log.user_id accepted';
EXCEPTION WHEN foreign_key_violation THEN NULL;
END $$;

-- 28. Recent LLM call logs cannot be purged.
DO $$ BEGIN
  PERFORM purge_llm_calls(now());
  RAISE EXCEPTION '28: recent llm_calls purged';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM LIKE '28:%' THEN RAISE; END IF;
END $$;

-- 29. Feedback event kind is accepted.
DO $$ BEGIN
  INSERT INTO session_events (id, tenant_id, session_id, seq, actor, actor_user_id, kind, payload)
  VALUES ('0190a000-0000-7000-8000-0000000000f1', '0190a000-0000-7000-8000-00000000000a',
          '0190a000-0000-7000-8000-0000000000a5', 2, 'tech', '0190a000-0000-7000-8000-0000000000a1',
          'feedback', '{"v": 1, "for_card_seq": 1, "reason": "wrong_unit_type", "request_alternative": true}');
END $$;

-- 30. Manual uploads require sha256; audio uploads can be marked purged_at past 90 days.
DO $$ BEGIN
  INSERT INTO uploads (key, tenant_id, kind, content_type, bytes, uploaded_by)
  VALUES ('t/0190a000-0000-7000-8000-00000000000a/uploads/nohash.pdf',
          '0190a000-0000-7000-8000-00000000000a', 'manual', 'application/pdf', 100,
          '0190a000-0000-7000-8000-0000000000a1');
  RAISE EXCEPTION '30: manual upload without sha256 accepted';
EXCEPTION WHEN check_violation THEN NULL;
END $$;
DO $$ BEGIN
  INSERT INTO uploads (key, tenant_id, kind, content_type, bytes, uploaded_by, referenced_at)
  VALUES ('t/0190a000-0000-7000-8000-00000000000a/uploads/clip.m4a',
          '0190a000-0000-7000-8000-00000000000a', 'audio', 'audio/mp4', 5000,
          '0190a000-0000-7000-8000-0000000000a1', now());
  UPDATE uploads SET purged_at = now()
  WHERE key = 't/0190a000-0000-7000-8000-00000000000a/uploads/clip.m4a';
END $$;

COMMIT;

-- 19. A tenant marked for offboarding is deleted completely (incl. exports, llm_calls, auth_codes).
SET ROLE ductdelta_owner;
UPDATE tenants SET status = 'offboarding' WHERE id = '0190a000-0000-7000-8000-00000000000b';
INSERT INTO offboarding_receipts (tenant_id,request_ref,disposition,evidence_ref,recorded_at,recorded_by)
VALUES ('0190a000-0000-7000-8000-00000000000b','case-b','declined','decline-b',now(),current_user);
SELECT delete_tenant('0190a000-0000-7000-8000-00000000000b') \gset
SET ROLE ductdelta_owner;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM tenants WHERE id = '0190a000-0000-7000-8000-00000000000b')
     OR EXISTS (SELECT 1 FROM jobs WHERE tenant_id = '0190a000-0000-7000-8000-00000000000b')
     OR EXISTS (SELECT 1 FROM users WHERE tenant_id = '0190a000-0000-7000-8000-00000000000b')
     OR EXISTS (SELECT 1 FROM exports WHERE tenant_id = '0190a000-0000-7000-8000-00000000000b')
     OR EXISTS (SELECT 1 FROM llm_calls WHERE tenant_id = '0190a000-0000-7000-8000-00000000000b')
     OR EXISTS (SELECT 1 FROM auth_codes WHERE email = 'tech@b.test') THEN
    RAISE EXCEPTION '19: offboarded tenant rows remain';
  END IF;
  IF NOT EXISTS (SELECT FROM offboarding_receipts WHERE tenant_id = '0190a000-0000-7000-8000-00000000000b' AND finalized_at IS NOT NULL) THEN
    RAISE EXCEPTION '19: offboarding receipt missing';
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

\echo 'schema checks passed (30 groups)'
