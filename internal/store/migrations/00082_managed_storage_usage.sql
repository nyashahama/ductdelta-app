-- +goose Up
CREATE TABLE managed_storage_usage (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  used_percent numeric(5,2) NOT NULL CHECK (used_percent BETWEEN 0 AND 100),
  observed_at timestamptz NOT NULL
);
REVOKE ALL ON managed_storage_usage FROM PUBLIC, ductdelta_app;

-- +goose StatementBegin
CREATE FUNCTION storage_ingest_paused() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT COALESCE((SELECT used_percent >= 90 FROM public.managed_storage_usage WHERE singleton), false);
$$;
-- +goose StatementEnd
REVOKE ALL ON FUNCTION storage_ingest_paused() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION storage_ingest_paused() TO ductdelta_app;
-- +goose Down
DROP FUNCTION storage_ingest_paused();
DROP TABLE managed_storage_usage;
