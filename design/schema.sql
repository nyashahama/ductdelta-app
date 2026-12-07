-- DuctDelta v2 schema (PostgreSQL 18 + pgvector).
--
-- This file is the authoritative schema design. M1 splits it, unchanged in
-- meaning, into goose migrations under internal/store/migrations; after that the
-- migrations are the source of truth and this file is regenerated from them.
--
-- Assumptions:
--   * Runs as ductdelta_owner in a fresh database.
--   * The cluster already has roles ductdelta_owner (schema owner, runs
--     migrations) and ductdelta_app (runtime: LOGIN, NOSUPERUSER, NOBYPASSRLS).
--   * River (background jobs) creates its own tables with its own migrations.
--
-- Tenancy: every tenant-owned table has tenant_id and a row-level security
-- policy on current_tenant(), read from the transaction setting app.tenant_id.
-- With the setting absent, the runtime role sees no tenant rows (fails closed).
-- Child rows reference parents through (tenant_id, id) so a row can never point
-- at another tenant's record.
--
-- Verified by design/tools/check-schema.sh (applies this file and
-- design/schema_test.sql to a disposable Unix-socket cluster).

\set ON_ERROR_STOP on

CREATE EXTENSION IF NOT EXISTS citext;
CREATE EXTENSION IF NOT EXISTS vector;

-- ---------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------

-- The tenant of the current transaction, or NULL when unset.
CREATE FUNCTION current_tenant() RETURNS uuid
LANGUAGE sql STABLE PARALLEL SAFE AS $$
  SELECT nullif(current_setting('app.tenant_id', true), '')::uuid
$$;

-- Maintains updated_at and increments version on every UPDATE of rows edited by
-- people. Callers update with "WHERE id = $1 AND version = $2" for optimistic
-- concurrency; the trigger guarantees the version always moves forward.
CREATE FUNCTION touch_versioned_row() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at := now();
  NEW.version := OLD.version + 1;
  RETURN NEW;
END
$$;

-- ---------------------------------------------------------------------------
-- Tenants, people, authentication
-- ---------------------------------------------------------------------------

CREATE TABLE tenants (
  id                   uuid PRIMARY KEY DEFAULT uuidv7(),
  name                 text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  time_zone            text NOT NULL DEFAULT 'UTC',
  unit_system          text NOT NULL DEFAULT 'imperial' CHECK (unit_system IN ('imperial', 'metric')),
  llm_daily_budget_usd numeric(10, 2) NOT NULL DEFAULT 50 CHECK (llm_daily_budget_usd >= 0),
  status               text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'offboarding')),
  created_at           timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE users (
  id             uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id      uuid NOT NULL REFERENCES tenants (id),
  email          citext NOT NULL UNIQUE CHECK (email ~ '^[^@\s]+@[^@\s]+$'),
  name           text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  role           text NOT NULL CHECK (role IN ('tech', 'lead', 'admin')),
  active         boolean NOT NULL DEFAULT true,
  deactivated_at timestamptz,
  anonymized_at  timestamptz,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  version        integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  CHECK (active = (deactivated_at IS NULL)),
  CHECK (anonymized_at IS NULL OR NOT active)
);

-- One-time sign-in codes. Keyed by email, not tenant: sign-in starts before the
-- tenant is known. Holds no tenant data. code_hash is HMAC-SHA256(secret, code)
-- so a leaked dump cannot brute-force the 6-digit space offline.
CREATE TABLE auth_codes (
  id           uuid PRIMARY KEY DEFAULT uuidv7(),
  email        citext NOT NULL,
  code_hash    bytea NOT NULL CHECK (length(code_hash) = 32),
  attempts     integer NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 5),
  requested_ip inet,
  expires_at   timestamptz NOT NULL,
  used_at      timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX auth_codes_email_created ON auth_codes (email, created_at DESC);
CREATE INDEX auth_codes_ip_created ON auth_codes (requested_ip, created_at DESC) WHERE requested_ip IS NOT NULL;
CREATE INDEX auth_codes_created ON auth_codes (created_at);

CREATE TABLE auth_sessions (
  id                  uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id           uuid NOT NULL,
  user_id             uuid NOT NULL,
  token_hash          bytea NOT NULL UNIQUE,
  kind                text NOT NULL CHECK (kind IN ('bearer', 'cookie')),
  user_agent          text,
  created_at          timestamptz NOT NULL DEFAULT now(),
  last_seen_at        timestamptz NOT NULL DEFAULT now(),
  expires_at          timestamptz NOT NULL,
  absolute_expires_at timestamptz NOT NULL,
  revoked_at          timestamptz,
  FOREIGN KEY (tenant_id, user_id) REFERENCES users (tenant_id, id) ON DELETE CASCADE,
  CHECK (expires_at <= absolute_expires_at)
);
CREATE INDEX auth_sessions_user ON auth_sessions (user_id) WHERE revoked_at IS NULL;
CREATE INDEX auth_sessions_cleanup ON auth_sessions (expires_at);

-- ---------------------------------------------------------------------------
-- Equipment catalogue (global, not tenant-owned)
-- ---------------------------------------------------------------------------

CREATE TABLE manufacturers (
  id         uuid PRIMARY KEY DEFAULT uuidv7(),
  name       citext NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE equipment_models (
  id              uuid PRIMARY KEY DEFAULT uuidv7(),
  manufacturer_id uuid NOT NULL REFERENCES manufacturers (id),
  family          text NOT NULL CHECK (length(family) BETWEEN 1 AND 100),
  model_pattern   text NOT NULL,  -- POSIX regex over model numbers, anchored by the matcher
  kind            text NOT NULL CHECK (kind IN ('rooftop', 'split', 'chiller', 'refrigeration', 'other')),
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (manufacturer_id, family)
);

-- ---------------------------------------------------------------------------
-- Sites and assets
-- ---------------------------------------------------------------------------

CREATE TABLE sites (
  id           uuid PRIMARY KEY,
  tenant_id    uuid NOT NULL REFERENCES tenants (id),
  name         text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  address      text,
  external_ref text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  version      integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, external_ref)
);

CREATE TABLE assets (
  id                  uuid PRIMARY KEY,
  tenant_id           uuid NOT NULL REFERENCES tenants (id),
  site_id             uuid NOT NULL,
  equipment_model_id  uuid REFERENCES equipment_models (id),
  manufacturer_text   text NOT NULL CHECK (length(manufacturer_text) BETWEEN 1 AND 100),
  model_text          text NOT NULL CHECK (length(model_text) BETWEEN 1 AND 100),
  serial              text,
  refrigerant         text,
  voltage             text,
  installed_on        date,
  nameplate_photo_key text,
  external_ref        text,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  version             integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, external_ref),
  FOREIGN KEY (tenant_id, site_id) REFERENCES sites (tenant_id, id)
);
CREATE UNIQUE INDEX assets_unique_serial
  ON assets (tenant_id, lower(manufacturer_text), serial) WHERE serial IS NOT NULL;
CREATE INDEX assets_site ON assets (tenant_id, site_id);

-- ---------------------------------------------------------------------------
-- Uploaded objects (photos, audio, PDFs) awaiting or holding a reference
-- ---------------------------------------------------------------------------

CREATE TABLE uploads (
  key           text PRIMARY KEY CHECK (key ~ '^t/[0-9a-f-]{36}/'),
  tenant_id     uuid NOT NULL REFERENCES tenants (id),
  kind          text NOT NULL CHECK (kind IN ('photo', 'audio', 'manual', 'import')),
  content_type  text NOT NULL,
  bytes         bigint NOT NULL CHECK (bytes > 0),
  sha256        bytea CHECK (sha256 IS NULL OR length(sha256) = 32),  -- enforced via S3/R2 ChecksumSHA256 on PUT; required for manuals
  uploaded_by   uuid NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  referenced_at timestamptz,  -- set when a record starts using the object; NULL after 24 h means sweep it
  purged_at     timestamptz,  -- set when object blob is deleted from R2 (e.g. 90-day audio retention or document delete)
  UNIQUE (tenant_id, key),
  CHECK (substr(key, 3, 36) = tenant_id::text),
  CHECK (kind <> 'manual' OR sha256 IS NOT NULL),
  FOREIGN KEY (tenant_id, uploaded_by) REFERENCES users (tenant_id, id)
);
CREATE INDEX uploads_unreferenced ON uploads (created_at) WHERE referenced_at IS NULL AND purged_at IS NULL;
CREATE INDEX uploads_audio_purge ON uploads (created_at) WHERE kind = 'audio' AND purged_at IS NULL;

-- ---------------------------------------------------------------------------
-- Library
-- ---------------------------------------------------------------------------

CREATE TABLE documents (
  id             uuid PRIMARY KEY,
  tenant_id      uuid NOT NULL REFERENCES tenants (id),
  title          text NOT NULL CHECK (length(title) BETWEEN 1 AND 300),
  kind           text NOT NULL CHECK (kind IN ('service', 'install', 'wiring', 'controls', 'parts', 'other')),
  blob_key       text NOT NULL,
  sha256         bytea NOT NULL CHECK (length(sha256) = 32),
  page_count     integer CHECK (page_count BETWEEN 1 AND 2000),
  status         text NOT NULL DEFAULT 'uploaded'
                 CHECK (status IN ('uploaded', 'processing', 'ready', 'ready_with_gaps', 'failed')),
  failure_reason text,
  uploaded_by    uuid NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  version        integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, blob_key) REFERENCES uploads (tenant_id, key),
  FOREIGN KEY (tenant_id, uploaded_by) REFERENCES users (tenant_id, id),
  CHECK ((status = 'failed') = (failure_reason IS NOT NULL))
);
-- Deduplicate active manuals per tenant without letting a failed upload block retry.
CREATE UNIQUE INDEX documents_unique_sha256 ON documents (tenant_id, sha256) WHERE status <> 'failed';

CREATE TABLE document_models (
  tenant_id          uuid NOT NULL,
  document_id        uuid NOT NULL,
  equipment_model_id uuid NOT NULL REFERENCES equipment_models (id),
  PRIMARY KEY (document_id, equipment_model_id),
  FOREIGN KEY (tenant_id, document_id) REFERENCES documents (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX document_models_model ON document_models (tenant_id, equipment_model_id);

CREATE TABLE pages (
  id          uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id   uuid NOT NULL,
  document_id uuid NOT NULL,
  number      integer NOT NULL CHECK (number >= 1),
  status      text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'done', 'failed')),
  image_key   text,
  text        text,
  text_source text CHECK (text_source IN ('pdf', 'vision')),
  kind        text CHECK (kind IN ('fault_table', 'wiring', 'parts', 'procedure', 'spec', 'other')),
  warnings    text[] NOT NULL DEFAULT '{}',
  tsv         tsvector GENERATED ALWAYS AS (to_tsvector('english', coalesce(text, ''))) STORED,
  embedding   vector(1024),
  attempts    integer NOT NULL DEFAULT 0,
  last_error  text,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, document_id, id),
  UNIQUE (document_id, number),
  FOREIGN KEY (tenant_id, document_id) REFERENCES documents (tenant_id, id) ON DELETE CASCADE,
  CHECK (status <> 'done' OR (text IS NOT NULL AND text_source IS NOT NULL AND kind IS NOT NULL AND image_key IS NOT NULL))
);
CREATE INDEX pages_document ON pages (tenant_id, document_id, number);
CREATE INDEX pages_tsv ON pages USING gin (tsv);
-- Vector queries run with SET LOCAL hnsw.iterative_scan = relaxed_order (pgvector 0.8+)
-- so tenant RLS + document_models filters never starve small tenants of recall.
CREATE INDEX pages_embedding ON pages USING hnsw (embedding vector_cosine_ops);
CREATE INDEX pages_pending ON pages (document_id) WHERE status = 'pending';
CREATE INDEX pages_unembedded ON pages (document_id) WHERE status = 'done' AND embedding IS NULL;

-- Scoped to (document_id, page_id); model filtering joins through document_models
-- so multi-model manuals and duplicate-upload model links stay in sync automatically.
CREATE TABLE fault_codes (
  id              uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id       uuid NOT NULL,
  document_id     uuid NOT NULL,
  page_id         uuid NOT NULL,
  code            text NOT NULL CHECK (length(code) BETWEEN 1 AND 40),
  meaning         text NOT NULL,
  probable_causes text[] NOT NULL DEFAULT '{}',
  FOREIGN KEY (tenant_id, document_id, page_id) REFERENCES pages (tenant_id, document_id, id) ON DELETE CASCADE
);
CREATE INDEX fault_codes_lookup ON fault_codes (tenant_id, upper(code), document_id);
CREATE INDEX fault_codes_document ON fault_codes (tenant_id, document_id);

CREATE TABLE parts (
  id          uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id   uuid NOT NULL,
  document_id uuid NOT NULL,
  page_id     uuid NOT NULL,
  part_number text NOT NULL CHECK (length(part_number) BETWEEN 1 AND 60),
  description text NOT NULL,
  FOREIGN KEY (tenant_id, document_id, page_id) REFERENCES pages (tenant_id, document_id, id) ON DELETE CASCADE
);
CREATE INDEX parts_lookup ON parts (tenant_id, upper(part_number), document_id);
CREATE INDEX parts_document ON parts (tenant_id, document_id);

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

ALTER TABLE tenants ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_self ON tenants USING (id = current_tenant());

-- ---------------------------------------------------------------------------
-- Privileged functions (SECURITY DEFINER, owned by ductdelta_owner)
-- Each does one narrow thing the runtime role cannot do directly.
-- ---------------------------------------------------------------------------

-- Sign-in: find the active user for an email before the tenant is known.
CREATE FUNCTION find_sign_in_user(p_email citext)
RETURNS TABLE (user_id uuid, tenant_id uuid, role text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT u.id, u.tenant_id, u.role
  FROM users u JOIN tenants t ON t.id = u.tenant_id
  WHERE u.email = p_email AND u.active AND t.status = 'active'
$$;

-- Authentication: resolve a token hash to its live session before the tenant is known.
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

-- Retention: delete audit entries older than two years (never newer).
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

-- Retention: delete LLM cost logs older than 13 months (never newer).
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

-- Offboarding: hard-delete every row of a tenant already marked 'offboarding'.
-- Object storage is deleted separately by the worker before this runs.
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
