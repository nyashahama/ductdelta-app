-- +goose Up
-- A human check at the visit is separate from a later callback decision.
ALTER TABLE fix_records ADD COLUMN service_result text
 CHECK (service_result IN ('restored','unverified'));
-- +goose Down
ALTER TABLE fix_records DROP COLUMN service_result;
