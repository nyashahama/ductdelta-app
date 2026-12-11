-- +goose Up
-- Lets the worker publish the last provider reading and its age as metrics.
-- +goose StatementBegin
CREATE FUNCTION storage_usage_observation(OUT used_percent float8, OUT age_seconds float8)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT used_percent::float8, extract(epoch FROM clock_timestamp() - observed_at)::float8
  FROM public.managed_storage_usage WHERE singleton;
$$;
-- +goose StatementEnd
REVOKE ALL ON FUNCTION storage_usage_observation() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION storage_usage_observation() TO ductdelta_app;

-- +goose Down
DROP FUNCTION storage_usage_observation();
