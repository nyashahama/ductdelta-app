-- +goose Up
ALTER TABLE public.imports ADD COLUMN source_sha256 bytea
  CHECK (source_sha256 IS NULL OR length(source_sha256) = 32);

-- Older workers checked a declared upload checksum on every full download.
UPDATE public.imports i SET source_sha256=u.sha256
FROM public.uploads u WHERE u.key=i.file_key AND u.sha256 IS NOT NULL;

-- During a rolling deployment older callers do not supply the new column.
-- +goose StatementBegin
CREATE FUNCTION public.import_declared_digest() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  SELECT u.sha256 INTO NEW.source_sha256 FROM public.uploads u WHERE u.key=NEW.file_key;
  RETURN NEW;
END;
$$;
-- +goose StatementEnd
CREATE TRIGGER import_declared_digest BEFORE INSERT ON public.imports
  FOR EACH ROW WHEN (NEW.source_sha256 IS NULL) EXECUTE FUNCTION public.import_declared_digest();
-- +goose Down
DROP TRIGGER import_declared_digest ON public.imports;
DROP FUNCTION public.import_declared_digest();
ALTER TABLE public.imports DROP COLUMN source_sha256;
