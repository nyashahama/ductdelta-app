-- +goose Up
CREATE TABLE diagnostic_admissions (
  tenant_id uuid NOT NULL,
  session_id uuid PRIMARY KEY,
  attempt_id uuid NOT NULL,
  expires_at timestamptz NOT NULL,
  FOREIGN KEY (tenant_id, session_id) REFERENCES sessions (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX diagnostic_admissions_tenant ON diagnostic_admissions (tenant_id, expires_at);

CREATE TABLE model_call_reservations (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  session_id uuid,
  purpose text NOT NULL CHECK (purpose IN ('step', 'label_outcome', 'bench')),
  maximum_usd numeric(12,6) NOT NULL CHECK (maximum_usd > 0),
  started_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY (tenant_id, session_id) REFERENCES sessions (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX model_call_reservations_tenant_day ON model_call_reservations (tenant_id, started_at);

ALTER TABLE diagnostic_admissions ENABLE ROW LEVEL SECURITY;
CREATE POLICY diagnostic_admissions_tenant ON diagnostic_admissions
  USING (tenant_id = current_tenant()) WITH CHECK (tenant_id = current_tenant());
ALTER TABLE model_call_reservations ENABLE ROW LEVEL SECURITY;
CREATE POLICY model_call_reservations_tenant ON model_call_reservations
  USING (tenant_id = current_tenant()) WITH CHECK (tenant_id = current_tenant());
GRANT SELECT, INSERT, UPDATE, DELETE ON diagnostic_admissions, model_call_reservations TO ductdelta_app;

-- +goose Down
DROP TABLE model_call_reservations;
DROP TABLE diagnostic_admissions;
