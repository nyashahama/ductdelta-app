-- +goose Up
ALTER TABLE sites ADD COLUMN create_fingerprint bytea
  CHECK (create_fingerprint IS NULL OR length(create_fingerprint) = 32);
ALTER TABLE assets ADD COLUMN create_fingerprint bytea
  CHECK (create_fingerprint IS NULL OR length(create_fingerprint) = 32);
