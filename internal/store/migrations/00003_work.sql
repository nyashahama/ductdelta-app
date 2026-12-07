-- +goose Up

-- ---------------------------------------------------------------------------
-- Work: jobs, sessions, events
-- ---------------------------------------------------------------------------

CREATE TABLE jobs (
  id             uuid PRIMARY KEY,
  tenant_id      uuid NOT NULL REFERENCES tenants (id),
  asset_id       uuid,
  assigned_to    uuid,
  created_by     uuid,
  external_ref   text,
  reported_fault text,
  source         text NOT NULL DEFAULT 'app' CHECK (source IN ('app', 'import')),
  status         text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'in_progress', 'closed', 'cancelled')),
  opened_at      timestamptz NOT NULL DEFAULT now(),
  closed_at      timestamptz,
  resolution_notes text,  -- imported history only; app jobs record resolution in fix_records
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  version        integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, external_ref),
  FOREIGN KEY (tenant_id, asset_id) REFERENCES assets (tenant_id, id),
  FOREIGN KEY (tenant_id, assigned_to) REFERENCES users (tenant_id, id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES users (tenant_id, id),
  CHECK ((status IN ('closed', 'cancelled')) = (closed_at IS NOT NULL)),
  CHECK (source = 'import' OR created_by IS NOT NULL)
);
CREATE INDEX jobs_assigned ON jobs (tenant_id, assigned_to, status);
CREATE INDEX jobs_asset_time ON jobs (tenant_id, asset_id, opened_at);

CREATE TABLE sessions (
  id                       uuid PRIMARY KEY,
  tenant_id                uuid NOT NULL REFERENCES tenants (id),
  job_id                   uuid NOT NULL,
  started_by               uuid NOT NULL,
  status                   text NOT NULL DEFAULT 'active'
                           CHECK (status IN ('active', 'concluded', 'closed', 'abandoned')),
  next_seq                 bigint NOT NULL DEFAULT 1 CHECK (next_seq >= 1),
  state                    jsonb NOT NULL DEFAULT '{}',  -- cache derived from events (design/12-events.md)
  state_version            integer NOT NULL DEFAULT 1,   -- shape version of state; a bump triggers a rebuild
  pending_step_for_seq     bigint,
  pending_step_attempt     uuid,                         -- fencing token for the active generation attempt
  pending_step_lease_until timestamptz,
  last_activity_at         timestamptz NOT NULL DEFAULT now(),
  created_at               timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, job_id) REFERENCES jobs (tenant_id, id),
  FOREIGN KEY (tenant_id, started_by) REFERENCES users (tenant_id, id),
  CHECK ((pending_step_for_seq IS NULL) = (pending_step_lease_until IS NULL)
     AND (pending_step_for_seq IS NULL) = (pending_step_attempt IS NULL)),
  CHECK (status NOT IN ('closed', 'abandoned') OR pending_step_for_seq IS NULL)
);
CREATE UNIQUE INDEX sessions_one_open_per_job ON sessions (job_id) WHERE status IN ('active', 'concluded');
CREATE INDEX sessions_expired_leases ON sessions (pending_step_lease_until) WHERE pending_step_lease_until IS NOT NULL;
CREATE INDEX sessions_idle ON sessions (last_activity_at) WHERE status IN ('active', 'concluded');

-- Append-only: the runtime role may INSERT and SELECT only.
CREATE TABLE session_events (
  id                uuid PRIMARY KEY,
  tenant_id         uuid NOT NULL,
  session_id        uuid NOT NULL,
  seq               bigint NOT NULL CHECK (seq >= 1),
  actor             text NOT NULL CHECK (actor IN ('tech', 'brain', 'system')),
  actor_user_id     uuid,
  kind              text NOT NULL CHECK (kind IN (
                      'symptom', 'photo', 'audio', 'transcript', 'reading', 'answer', 'skip',
                      'correction', 'feedback', 'step_card', 'superseded_card', 'conclusion_accepted',
                      'conclusion_rejected', 'note', 'error', 'abandoned', 'resumed')),
  payload           jsonb NOT NULL CHECK (jsonb_typeof(payload) = 'object' AND payload ? 'v'),
  client_created_at timestamptz,
  created_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (session_id, seq),
  FOREIGN KEY (tenant_id, session_id) REFERENCES sessions (tenant_id, id),
  FOREIGN KEY (tenant_id, actor_user_id) REFERENCES users (tenant_id, id),
  CHECK ((actor = 'tech') = (actor_user_id IS NOT NULL))
);

-- ---------------------------------------------------------------------------
-- Outcomes
-- ---------------------------------------------------------------------------

CREATE TABLE fix_records (
  id                 uuid PRIMARY KEY,
  tenant_id          uuid NOT NULL REFERENCES tenants (id),
  job_id             uuid NOT NULL,
  session_id         uuid,
  asset_id           uuid NOT NULL,
  symptom            text NOT NULL,
  fault_codes        text[] NOT NULL DEFAULT '{}',
  root_cause         text NOT NULL CHECK (length(root_cause) BETWEEN 1 AND 2000),
  action             text NOT NULL CHECK (length(action) BETWEEN 1 AND 4000),
  notes              text,
  accepted_brain_conclusion boolean NOT NULL DEFAULT false,
  brain_top_causes   jsonb NOT NULL DEFAULT '[]',
  confirmed_by       uuid NOT NULL,
  confirmed_at       timestamptz NOT NULL DEFAULT now(),
  editable_until     timestamptz NOT NULL,
  reviewed_by        uuid,
  reviewed_at        timestamptz,
  outcome            text NOT NULL DEFAULT 'pending' CHECK (outcome IN ('pending', 'held', 'callback', 'unknown')),
  outcome_source     text CHECK (outcome_source IN ('labeller', 'lead')),
  outcome_checked_at timestamptz,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  version            integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, job_id) REFERENCES jobs (tenant_id, id),
  FOREIGN KEY (tenant_id, session_id) REFERENCES sessions (tenant_id, id),
  FOREIGN KEY (tenant_id, asset_id) REFERENCES assets (tenant_id, id),
  FOREIGN KEY (tenant_id, confirmed_by) REFERENCES users (tenant_id, id),
  FOREIGN KEY (tenant_id, reviewed_by) REFERENCES users (tenant_id, id),
  CHECK ((reviewed_by IS NULL) = (reviewed_at IS NULL)),
  CHECK ((outcome = 'pending') = (outcome_source IS NULL))
);
-- A reopened job (UC13) keeps its prior fix record and records a new one on re-close;
-- each session still produces at most one fix record.
CREATE UNIQUE INDEX fix_records_one_per_session ON fix_records (session_id) WHERE session_id IS NOT NULL;
CREATE INDEX fix_records_job ON fix_records (tenant_id, job_id, confirmed_at DESC);
CREATE INDEX fix_records_outcome_due ON fix_records (confirmed_at) WHERE outcome = 'pending';
CREATE INDEX fix_records_asset ON fix_records (tenant_id, asset_id, confirmed_at);

CREATE TABLE parts_used (
  id            uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id     uuid NOT NULL,
  fix_record_id uuid NOT NULL,
  part_number   text NOT NULL CHECK (length(part_number) BETWEEN 1 AND 60),
  description   text,
  quantity      numeric(10, 2) NOT NULL CHECK (quantity > 0),
  FOREIGN KEY (tenant_id, fix_record_id) REFERENCES fix_records (tenant_id, id) ON DELETE CASCADE
);

CREATE TABLE refrigerant_log (
  id            uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id     uuid NOT NULL,
  fix_record_id uuid NOT NULL,
  refrigerant   text NOT NULL CHECK (refrigerant ~ '^R-?[0-9A-Z]+$'),
  recovered_lb  numeric(8, 2) NOT NULL DEFAULT 0 CHECK (recovered_lb >= 0),
  charged_lb    numeric(8, 2) NOT NULL DEFAULT 0 CHECK (charged_lb >= 0),
  FOREIGN KEY (tenant_id, fix_record_id) REFERENCES fix_records (tenant_id, id) ON DELETE CASCADE,
  CHECK (recovered_lb > 0 OR charged_lb > 0)
);

CREATE TABLE callbacks (
  id            uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id     uuid NOT NULL,
  fix_record_id uuid NOT NULL,
  later_job_id  uuid NOT NULL,
  days_after    integer NOT NULL CHECK (days_after >= 0),
  related       boolean NOT NULL,
  rationale     text NOT NULL,
  decided_by    text NOT NULL CHECK (decided_by IN ('labeller', 'lead')),
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (fix_record_id, later_job_id),
  FOREIGN KEY (tenant_id, fix_record_id) REFERENCES fix_records (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, later_job_id) REFERENCES jobs (tenant_id, id)
);

-- ---------------------------------------------------------------------------
-- Imports, idempotency, cost tracking, audit
-- ---------------------------------------------------------------------------

CREATE TABLE imports (
  id               uuid PRIMARY KEY,
  tenant_id        uuid NOT NULL REFERENCES tenants (id),
  kind             text NOT NULL CHECK (kind IN ('sites', 'assets', 'jobs')),
  file_key         text NOT NULL,
  mode             text NOT NULL CHECK (mode IN ('dry_run', 'apply')),
  status           text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'done', 'failed')),
  rows_total       integer,
  rows_created     integer,
  rows_updated     integer,
  rows_rejected    integer,
  error_report_key text,
  requested_by     uuid NOT NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  finished_at      timestamptz,
  FOREIGN KEY (tenant_id, file_key) REFERENCES uploads (tenant_id, key),
  FOREIGN KEY (tenant_id, requested_by) REFERENCES users (tenant_id, id)
);

CREATE TABLE exports (
  id             uuid PRIMARY KEY,
  tenant_id      uuid NOT NULL REFERENCES tenants (id),
  status         text NOT NULL DEFAULT 'queued'
                 CHECK (status IN ('queued', 'running', 'ready', 'expired', 'failed')),
  archive_key    text,
  failure_reason text,
  requested_by   uuid NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  finished_at    timestamptz,
  expires_at     timestamptz,
  FOREIGN KEY (tenant_id, requested_by) REFERENCES users (tenant_id, id),
  CHECK (archive_key IS NULL OR (archive_key ~ '^t/[0-9a-f-]{36}/exports/' AND substr(archive_key, 3, 36) = tenant_id::text)),
  CHECK (status <> 'ready' OR (archive_key IS NOT NULL AND expires_at IS NOT NULL)),
  CHECK (status NOT IN ('queued', 'running', 'failed') OR archive_key IS NULL),
  CHECK ((status = 'failed') = (failure_reason IS NOT NULL))
);
CREATE INDEX exports_tenant_created ON exports (tenant_id, created_at DESC);
CREATE INDEX exports_expiring ON exports (expires_at) WHERE status = 'ready';

-- Results of non-entity actions (such as close-out, cancel, reopen, review) keyed
-- by the client's idempotency key, so a retry returns the original result.
CREATE TABLE idempotency_keys (
  tenant_id    uuid NOT NULL REFERENCES tenants (id),
  key          uuid NOT NULL,
  request_hash bytea NOT NULL,
  status_code  integer NOT NULL,
  response     jsonb NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, key)
);
CREATE INDEX idempotency_keys_created ON idempotency_keys (created_at);

-- Insert-only for the runtime role; purged past 13 months via purge_llm_calls().
CREATE TABLE llm_calls (
  id                 uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id          uuid NOT NULL REFERENCES tenants (id),
  session_id         uuid,
  purpose            text NOT NULL CHECK (purpose IN (
                       'step', 'nameplate', 'draft_fix', 'transcribe_page', 'classify_page',
                       'extract_page', 'label_outcome', 'bench')),
  model              text NOT NULL,
  input_tokens       integer NOT NULL CHECK (input_tokens >= 0),
  output_tokens      integer NOT NULL CHECK (output_tokens >= 0),
  cache_read_tokens  integer NOT NULL DEFAULT 0 CHECK (cache_read_tokens >= 0),
  cache_write_tokens integer NOT NULL DEFAULT 0 CHECK (cache_write_tokens >= 0),
  cost_usd           numeric(12, 6) NOT NULL CHECK (cost_usd >= 0),
  latency_ms         integer NOT NULL CHECK (latency_ms >= 0),
  stop_reason        text,
  request_id         text,
  created_at         timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, session_id) REFERENCES sessions (tenant_id, id)
);
CREATE INDEX llm_calls_tenant_day ON llm_calls (tenant_id, created_at);

-- Append-only for the runtime role; purged past 2 years via purge_audit_log().
CREATE TABLE audit_log (
  id           uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id    uuid NOT NULL REFERENCES tenants (id),
  user_id      uuid,
  action       text NOT NULL,
  subject_type text NOT NULL,
  subject_id   uuid,
  detail       jsonb NOT NULL DEFAULT '{}',
  request_id   text,
  at           timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, user_id) REFERENCES users (tenant_id, id)
);
CREATE INDEX audit_log_subject ON audit_log (tenant_id, subject_type, subject_id, at);
