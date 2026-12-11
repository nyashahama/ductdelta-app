-- +goose Up
CREATE TABLE public.page_search_vectors (
  tenant_id uuid NOT NULL,
  page_id uuid NOT NULL,
  coarse public.halfvec(1024) NOT NULL,
  PRIMARY KEY (tenant_id, page_id),
  FOREIGN KEY (tenant_id, page_id) REFERENCES public.pages (tenant_id, id) ON DELETE CASCADE
);
ALTER TABLE public.page_search_vectors ALTER COLUMN coarse SET STORAGE PLAIN;
ALTER TABLE public.page_search_vectors ENABLE ROW LEVEL SECURITY;
CREATE POLICY page_search_vectors_read ON public.page_search_vectors FOR SELECT
  USING (tenant_id = public.current_tenant());
REVOKE ALL ON public.page_search_vectors FROM PUBLIC, ductdelta_app;
GRANT SELECT ON public.page_search_vectors TO ductdelta_app;

-- +goose StatementBegin
CREATE FUNCTION public.search_halfvector(value public.vector) RETURNS public.halfvec
LANGUAGE sql STABLE STRICT SET search_path = pg_catalog AS $$
  SELECT CASE WHEN EXISTS (SELECT FROM pg_catalog.pg_extension WHERE extname='vector' AND extversion='0.8.1')
              AND public.vector_dims(value)=1024 AND public.vector_norm(value) BETWEEN 0.5 AND 2
    THEN value::public.halfvec(1024) END;
$$;
-- +goose StatementEnd
REVOKE ALL ON FUNCTION public.search_halfvector(public.vector) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.search_halfvector(public.vector) TO ductdelta_app;

-- +goose StatementBegin
CREATE FUNCTION public.maintain_page_search_vector() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  projected public.halfvec(1024);
BEGIN
  IF TG_OP='UPDATE' AND (OLD.tenant_id,OLD.id) IS DISTINCT FROM (NEW.tenant_id,NEW.id) THEN
    DELETE FROM public.page_search_vectors WHERE tenant_id=OLD.tenant_id AND page_id=OLD.id;
  END IF;
  projected := public.search_halfvector(NEW.embedding);
  IF projected IS NULL THEN
    DELETE FROM public.page_search_vectors WHERE tenant_id=NEW.tenant_id AND page_id=NEW.id;
  ELSE
    INSERT INTO public.page_search_vectors AS present (tenant_id,page_id,coarse)
    VALUES (NEW.tenant_id,NEW.id,projected)
    ON CONFLICT (tenant_id,page_id) DO UPDATE SET coarse=EXCLUDED.coarse
    WHERE public.halfvec_send(present.coarse) IS DISTINCT FROM public.halfvec_send(EXCLUDED.coarse);
  END IF;
  RETURN NEW;
END;
$$;
-- +goose StatementEnd
REVOKE ALL ON FUNCTION public.maintain_page_search_vector() FROM PUBLIC, ductdelta_app;
CREATE TRIGGER maintain_page_search_vector AFTER INSERT OR UPDATE OF embedding,tenant_id,id ON public.pages
  FOR EACH ROW EXECUTE FUNCTION public.maintain_page_search_vector();
-- +goose Down
DROP TRIGGER maintain_page_search_vector ON public.pages;
DROP FUNCTION public.maintain_page_search_vector();
DROP FUNCTION public.search_halfvector(public.vector);
DROP TABLE public.page_search_vectors;
