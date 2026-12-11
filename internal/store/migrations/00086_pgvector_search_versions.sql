-- +goose Up
-- Keep the query bound and the owner backfill on the same certified kernels.
-- +goose StatementBegin
CREATE FUNCTION public.search_projection_supported() RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog AS $$
  SELECT EXISTS (SELECT FROM pg_catalog.pg_extension
                 WHERE extname='vector' AND extversion IN ('0.8.1','0.8.7'));
$$;
-- +goose StatementEnd
REVOKE ALL ON FUNCTION public.search_projection_supported() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.search_projection_supported() TO ductdelta_app;

-- +goose StatementBegin
CREATE OR REPLACE FUNCTION public.search_halfvector(value public.vector) RETURNS public.halfvec
LANGUAGE sql STABLE STRICT SET search_path = pg_catalog AS $$
  SELECT CASE WHEN public.search_projection_supported()
              AND public.vector_dims(value)=1024 AND public.vector_norm(value) BETWEEN 0.5 AND 2
    THEN value::public.halfvec(1024) END;
$$;
-- +goose StatementEnd
-- +goose Down
-- +goose StatementBegin
CREATE OR REPLACE FUNCTION public.search_halfvector(value public.vector) RETURNS public.halfvec
LANGUAGE sql STABLE STRICT SET search_path = pg_catalog AS $$
  SELECT CASE WHEN EXISTS (SELECT FROM pg_catalog.pg_extension WHERE extname='vector' AND extversion='0.8.1')
              AND public.vector_dims(value)=1024 AND public.vector_norm(value) BETWEEN 0.5 AND 2
    THEN value::public.halfvec(1024) END;
$$;
-- +goose StatementEnd
DROP FUNCTION public.search_projection_supported();
