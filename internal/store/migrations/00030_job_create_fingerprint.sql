-- +goose Up
-- Keep retry comparison stable when a job's assignment or fault changes.
ALTER TABLE jobs ADD COLUMN create_fingerprint bytea
  CHECK (create_fingerprint IS NULL OR length(create_fingerprint) = 32);
