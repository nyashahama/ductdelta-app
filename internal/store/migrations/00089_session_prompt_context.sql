-- +goose Up

-- Kept outside sessions so older binaries also exclude this internal prompt
-- input from tenant exports. The runtime can only append and read snapshots.
CREATE TABLE session_prompt_contexts (
  tenant_id uuid NOT NULL,
  session_id uuid NOT NULL,
  asset_id uuid,
  equipment_model_id uuid,
  context jsonb NOT NULL,
  PRIMARY KEY (tenant_id, session_id),
  FOREIGN KEY (tenant_id, session_id) REFERENCES sessions (tenant_id, id) ON DELETE CASCADE
);

ALTER TABLE session_prompt_contexts ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON session_prompt_contexts
  USING (tenant_id = current_tenant()) WITH CHECK (tenant_id = current_tenant());
GRANT SELECT, INSERT ON session_prompt_contexts TO ductdelta_app;

-- +goose StatementBegin
CREATE FUNCTION capture_session_prompt_context(p_tenant uuid, p_session uuid, p_legacy boolean)
RETURNS void
LANGUAGE sql SET search_path = public, pg_temp SET TimeZone = 'UTC' AS $$
  WITH subject AS (
    SELECT s.tenant_id, s.id AS session_id, s.created_at, j.id AS job_id,
      a.id AS asset_id, a.equipment_model_id, a.manufacturer_text, a.model_text, a.serial,
      a.refrigerant, a.voltage, a.installed_on, e.family, e.kind, m.name AS manufacturer,
      t.unit_system
    FROM sessions s
    JOIN tenants t ON t.id = s.tenant_id
    JOIN jobs j ON j.tenant_id = s.tenant_id AND j.id = s.job_id
    LEFT JOIN assets a ON a.tenant_id = j.tenant_id AND a.id = j.asset_id
    LEFT JOIN equipment_models e ON e.id = a.equipment_model_id
    LEFT JOIN manufacturers m ON m.id = e.manufacturer_id
    WHERE s.tenant_id = p_tenant AND s.id = p_session
  ), available_manuals AS (
    SELECT d.id
    FROM subject s
    JOIN document_models dm ON dm.tenant_id = s.tenant_id AND dm.equipment_model_id = s.equipment_model_id
    JOIN documents d ON d.tenant_id = dm.tenant_id AND d.id = dm.document_id
    WHERE d.status <> 'failed' AND EXISTS (
      SELECT 1 FROM pages p WHERE p.tenant_id = d.tenant_id AND p.document_id = d.id AND p.status = 'done'
    )
  ), code_index AS MATERIALIZED (
    SELECT f.id, f.code COLLATE "C" AS code, left(f.meaning, 120) AS meaning
    FROM available_manuals d
    JOIN pages p ON p.tenant_id = p_tenant AND p.document_id = d.id AND p.status = 'done'
    JOIN fault_codes f ON f.tenant_id = p.tenant_id AND f.document_id = d.id AND f.page_id = p.id
    ORDER BY code, f.id
    LIMIT 151
  ), recent_jobs AS (
    SELECT j.id, j.opened_at, j.status, j.reported_fault, j.resolution_notes
    FROM subject s
    JOIN jobs j ON j.tenant_id = s.tenant_id AND j.asset_id = s.asset_id
    WHERE j.id <> s.job_id AND j.opened_at <= s.created_at
    ORDER BY j.opened_at DESC, j.id DESC
    LIMIT 5
  ), history AS (
    SELECT jsonb_agg(jsonb_build_object(
        'job_id', j.id, 'opened_at', j.opened_at, 'status', j.status,
        'reported_fault', left(j.reported_fault, 240), 'root_cause', left(coalesce(f.root_cause, j.resolution_notes), 240),
        'action', left(f.action, 240), 'outcome', f.outcome
      ) ORDER BY j.opened_at DESC, j.id DESC) AS items
    FROM recent_jobs j
    LEFT JOIN LATERAL (
      SELECT root_cause, action, outcome FROM fix_records f
      WHERE f.tenant_id = p_tenant AND f.job_id = j.id
      ORDER BY confirmed_at DESC, id DESC LIMIT 1
    ) f ON true
  ), counts AS (
    SELECT (SELECT count(*) FROM available_manuals) AS manuals, (SELECT count(*) FROM code_index) AS codes
  )
  INSERT INTO session_prompt_contexts (tenant_id, session_id, asset_id, equipment_model_id, context)
  SELECT s.tenant_id, s.session_id, s.asset_id, s.equipment_model_id,
    jsonb_build_object(
      'source', CASE WHEN p_legacy THEN 'legacy_first_generation' ELSE 'session_start' END,
      'nameplate', jsonb_build_object(
        'manufacturer', s.manufacturer_text, 'model', s.model_text, 'serial', s.serial,
        'refrigerant', s.refrigerant, 'voltage', s.voltage, 'installed_on', s.installed_on
      ),
      'equipment_model', CASE WHEN s.equipment_model_id IS NOT NULL THEN jsonb_build_object(
        'manufacturer', s.manufacturer, 'family', s.family, 'kind', s.kind
      ) END,
      'unit_system', s.unit_system, 'available_manual_count', counts.manuals,
      'recent_jobs', coalesce(history.items, '[]'::jsonb),
      'fault_codes', coalesce((
        SELECT jsonb_agg(jsonb_build_object('code', code, 'meaning', meaning) ORDER BY code, id)
        FROM (SELECT * FROM code_index ORDER BY code, id LIMIT 150) AS first_codes
      ), '[]'::jsonb)
    )
    || CASE WHEN counts.manuals = 0 THEN '{"manual_notice":"No manuals available"}'::jsonb ELSE '{}'::jsonb END
    || CASE WHEN counts.codes > 150 THEN '{"fault_index_notice":"use lookup_fault_code"}'::jsonb ELSE '{}'::jsonb END
  FROM subject s CROSS JOIN counts CROSS JOIN history
  ON CONFLICT (tenant_id, session_id) DO NOTHING
$$;
-- +goose StatementEnd

REVOKE ALL ON FUNCTION capture_session_prompt_context(uuid, uuid, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION capture_session_prompt_context(uuid, uuid, boolean) TO ductdelta_app;

-- An AFTER INSERT trigger captures context for both binary versions and runs
-- only for rows actually inserted. PostgreSQL restores it after the data.
-- +goose StatementBegin
CREATE FUNCTION capture_new_session_prompt_context() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  PERFORM capture_session_prompt_context(NEW.tenant_id, NEW.id, false);
  RETURN NEW;
END;
$$;
-- +goose StatementEnd

REVOKE ALL ON FUNCTION capture_new_session_prompt_context() FROM PUBLIC;
CREATE TRIGGER sessions_capture_prompt_context AFTER INSERT ON sessions
  FOR EACH ROW EXECUTE FUNCTION capture_new_session_prompt_context();
-- +goose Down
DROP TRIGGER sessions_capture_prompt_context ON sessions;
DROP FUNCTION capture_new_session_prompt_context();
DROP FUNCTION capture_session_prompt_context(uuid, uuid, boolean);
DROP TABLE session_prompt_contexts;
