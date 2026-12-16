-- +goose Up
CREATE TABLE lead_requests (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  session_id uuid NOT NULL,
  requested_by uuid NOT NULL,
  recipient_id uuid NOT NULL,
  question text NOT NULL CHECK (length(btrim(question)) BETWEEN 1 AND 1000),
  requested_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  acknowledged_at timestamptz,
  answered_at timestamptz,
  reply text CHECK (length(btrim(reply)) BETWEEN 1 AND 2000),
  cancelled_at timestamptz,
  PRIMARY KEY (tenant_id,id),
  FOREIGN KEY (tenant_id,session_id) REFERENCES sessions (tenant_id,id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id,requested_by) REFERENCES users (tenant_id,id),
  FOREIGN KEY (tenant_id,recipient_id) REFERENCES users (tenant_id,id),
  CHECK (requested_by <> recipient_id),
  CHECK ((answered_at IS NULL) = (reply IS NULL)),
  CHECK (answered_at IS NULL OR (acknowledged_at IS NOT NULL AND cancelled_at IS NULL))
);
CREATE UNIQUE INDEX lead_requests_pending ON lead_requests (tenant_id,session_id)
  WHERE answered_at IS NULL AND cancelled_at IS NULL;
CREATE INDEX lead_requests_inbox ON lead_requests (tenant_id,recipient_id,requested_at,id)
  WHERE answered_at IS NULL AND cancelled_at IS NULL;
CREATE INDEX lead_requests_history ON lead_requests (tenant_id,session_id,requested_at,id);
ALTER TABLE lead_requests ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON lead_requests USING (tenant_id=current_tenant()) WITH CHECK (tenant_id=current_tenant());
GRANT SELECT,INSERT,UPDATE (acknowledged_at,answered_at,reply,cancelled_at) ON lead_requests TO ductdelta_app;

-- +goose Down
DROP TABLE lead_requests;
