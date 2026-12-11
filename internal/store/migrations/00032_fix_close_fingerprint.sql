-- +goose Up
ALTER TABLE fix_records ADD COLUMN create_fingerprint bytea
  CHECK (create_fingerprint IS NULL OR length(create_fingerprint) = 32);
