-- +goose Up

ALTER TABLE uploads ADD COLUMN media_verified_at timestamptz;
ALTER TABLE uploads ADD CONSTRAINT uploads_verified_media_kind
  CHECK (media_verified_at IS NULL OR kind IN ('photo', 'audio'));
