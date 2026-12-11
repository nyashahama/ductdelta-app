-- +goose Up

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
