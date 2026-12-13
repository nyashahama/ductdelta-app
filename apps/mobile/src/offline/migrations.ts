/**
 * Forward-only migrations for the on-device database (design/17-mobile.md §3).
 * Never edit a released entry; append a new one.
 */
export const migrations: readonly string[] = [
  `
  CREATE TABLE outbox_mutations (
    seq              INTEGER PRIMARY KEY AUTOINCREMENT,
    id               TEXT NOT NULL UNIQUE,
    resource_id      TEXT NOT NULL,
    method           TEXT NOT NULL CHECK (method IN ('POST', 'PATCH')),
    path             TEXT NOT NULL,
    if_match         TEXT,
    idempotency_key  TEXT,
    body_json        TEXT NOT NULL,
    status           TEXT NOT NULL DEFAULT 'pending'
                     CHECK (status IN ('pending', 'syncing', 'needs_attention')),
    attempts         INTEGER NOT NULL DEFAULT 0,
    last_status_code INTEGER,
    last_error       TEXT,
    server_current   TEXT,
    created_at       TEXT NOT NULL
  );

  CREATE TABLE local_attachments (
    local_ref      TEXT PRIMARY KEY,
    mutation_id    TEXT NOT NULL REFERENCES outbox_mutations (id) ON DELETE CASCADE,
    kind           TEXT NOT NULL CHECK (kind IN ('photo', 'audio')),
    content_type   TEXT NOT NULL,
    local_uri      TEXT NOT NULL,
    bytes          INTEGER NOT NULL,
    uploaded_key   TEXT,
    created_at     TEXT NOT NULL
  );
  CREATE INDEX local_attachments_mutation ON local_attachments (mutation_id);

  CREATE TABLE cached_jobs (
    id             TEXT PRIMARY KEY,
    payload_json   TEXT NOT NULL,
    updated_at     TEXT NOT NULL
  );

  CREATE TABLE cached_assets (
    id             TEXT PRIMARY KEY,
    payload_json   TEXT NOT NULL,
    updated_at     TEXT NOT NULL
  );

  CREATE TABLE cached_sessions (
    id             TEXT PRIMARY KEY,
    payload_json   TEXT NOT NULL,
    updated_at     TEXT NOT NULL
  );

  CREATE TABLE cached_pages (
    id                 TEXT PRIMARY KEY,
    document_id        TEXT NOT NULL,
    equipment_model_id TEXT NOT NULL,
    document_title     TEXT NOT NULL,
    number             INTEGER NOT NULL,
    kind               TEXT NOT NULL,
    text               TEXT NOT NULL,
    warnings_json      TEXT NOT NULL,
    local_image_uri    TEXT,
    image_bytes        INTEGER NOT NULL DEFAULT 0,
    last_accessed_at   TEXT NOT NULL
  );
  CREATE INDEX cached_pages_model ON cached_pages (equipment_model_id);
  CREATE INDEX cached_pages_lru   ON cached_pages (last_accessed_at ASC);

  CREATE TABLE cached_fault_codes (
    id                   TEXT PRIMARY KEY,
    equipment_model_id   TEXT NOT NULL,
    code                 TEXT NOT NULL,
    meaning              TEXT NOT NULL,
    probable_causes_json TEXT NOT NULL,
    page_id              TEXT NOT NULL,
    document_title       TEXT NOT NULL,
    page_number          INTEGER NOT NULL
  );
  CREATE INDEX cached_fc_lookup ON cached_fault_codes (equipment_model_id, code);

  CREATE TABLE sync_meta (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
  `,
  `
  CREATE TABLE cached_model_pages (
    equipment_model_id TEXT NOT NULL,
    page_id TEXT NOT NULL,
    PRIMARY KEY (equipment_model_id, page_id)
  );
  -- Model links belong to a whole document. Older caches recorded only
  -- one model on each row, but citations may identify additional models.
  WITH known_models(document_id, model_id) AS (
    SELECT document_id, equipment_model_id FROM cached_pages
    UNION
    SELECT p.document_id, c.equipment_model_id FROM cached_fault_codes c
    JOIN cached_pages p ON p.id = c.page_id
  )
  INSERT INTO cached_model_pages
    SELECT k.model_id, p.id FROM known_models k JOIN cached_pages p USING (document_id)
    UNION SELECT equipment_model_id, page_id FROM cached_fault_codes;
  `,
  `
  -- Existing phones have one cache owner. Never assign an unowned legacy
  -- change to whoever happens to open the updated app.
  ALTER TABLE outbox_mutations ADD COLUMN user_id TEXT;
  UPDATE outbox_mutations SET user_id = (
    SELECT json_extract(value, '$') FROM sync_meta WHERE key = 'owner_user_id'
  );
  CREATE INDEX outbox_user_seq ON outbox_mutations (user_id, seq);
  UPDATE sync_meta SET key = 'draft:' || substr(key, length('reading-draft:') + 1)
    WHERE key GLOB 'reading-draft:*';
  `,
  `
  -- A link can outlive the site/asset cache. This summary never goes on the wire.
  ALTER TABLE outbox_mutations ADD COLUMN unit_preview_json TEXT;
  `,
  `
  CREATE TABLE cached_parts (
    id          TEXT PRIMARY KEY,
    page_id     TEXT NOT NULL REFERENCES cached_pages(id) ON DELETE CASCADE,
    part_number TEXT NOT NULL,
    description TEXT NOT NULL
  );
  CREATE INDEX cached_parts_page ON cached_parts (page_id);
  -- Refresh the index on the next automatic check, keeping every saved scan.
  DELETE FROM sync_meta WHERE key GLOB 'manual:*';
  `,
];
