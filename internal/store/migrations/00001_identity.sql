-- +goose Up

CREATE EXTENSION IF NOT EXISTS citext;
CREATE EXTENSION IF NOT EXISTS vector;

-- ---------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------

-- The tenant of the current transaction, or NULL when unset.
-- +goose StatementBegin
CREATE FUNCTION current_tenant() RETURNS uuid
LANGUAGE sql STABLE PARALLEL SAFE AS $$
  SELECT nullif(current_setting('app.tenant_id', true), '')::uuid
$$;
-- +goose StatementEnd

-- Maintains updated_at and increments version on every UPDATE of rows edited by
-- people. Callers update with "WHERE id = $1 AND version = $2" for optimistic
-- concurrency; the trigger guarantees the version always moves forward.
-- +goose StatementBegin
CREATE FUNCTION touch_versioned_row() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at := now();
  NEW.version := OLD.version + 1;
  RETURN NEW;
END
$$;
-- +goose StatementEnd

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
