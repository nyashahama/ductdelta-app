-- +goose Up
-- Global worker outbox receipts. No recipient, content, template variables or
-- application record IDs are stored here. Held references stay fenced.
CREATE TABLE email_deliveries (
  reference text PRIMARY KEY CHECK (reference ~ '^[a-f0-9]{64}$'),
  payload_fingerprint bytea NOT NULL CHECK (length(payload_fingerprint) = 32),
  provider_scope bytea NOT NULL CHECK (length(provider_scope) = 32),
  provider text NOT NULL CHECK (provider IN ('resend', 'postmark', 'ses', 'log')),
  status text NOT NULL CHECK (status IN ('sending', 'accepted', 'held', 'safe_retry', 'dedup_retry', 'rejected')),
  attempt_id uuid NOT NULL DEFAULT uuidv7(),
  provider_message_id text,
  started_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  reconciled_at timestamptz,
  CHECK (provider_message_id IS NULL OR status = 'accepted'),
  CHECK (reconciled_at IS NULL OR (status = 'accepted' AND provider_message_id IS NOT NULL))
);

GRANT SELECT, INSERT ON email_deliveries TO ductdelta_app;
GRANT UPDATE (provider, provider_scope, status, attempt_id, provider_message_id, updated_at) ON email_deliveries TO ductdelta_app;
