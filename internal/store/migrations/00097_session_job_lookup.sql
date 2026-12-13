-- +goose Up
-- The open-session constraint omits ended visits. Fetch both kinds by the
-- assigned job IDs on each page without scanning a tenant's whole history.
CREATE INDEX sessions_job ON sessions (tenant_id, job_id);

-- +goose Down
DROP INDEX sessions_job;
