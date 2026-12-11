-- +goose Up

-- Operator entries (contributed_by IS NULL) are global. A tenant's contributions
-- are visible only to that tenant, so no tenant learns another's model names.
ALTER TABLE public.equipment_models ENABLE ROW LEVEL SECURITY;
CREATE POLICY catalogue_read ON public.equipment_models FOR SELECT
  USING (contributed_by IS NULL OR contributed_by = public.current_tenant());
CREATE POLICY catalogue_contribute ON public.equipment_models FOR INSERT
  WITH CHECK (contributed_by = public.current_tenant());

-- Family names are unique among operator entries and within each tenant's own.
ALTER TABLE public.equipment_models DROP CONSTRAINT equipment_models_manufacturer_id_family_key;
CREATE UNIQUE INDEX equipment_models_operator_family ON public.equipment_models (manufacturer_id, family)
  WHERE contributed_by IS NULL;
CREATE UNIQUE INDEX equipment_models_tenant_family ON public.equipment_models (contributed_by, manufacturer_id, family)
  WHERE contributed_by IS NOT NULL;

-- Records may link only operator entries or their own tenant's contributions.
-- +goose StatementBegin
CREATE FUNCTION public.check_visible_equipment_model() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF NEW.equipment_model_id IS NOT NULL
     AND (TG_OP = 'INSERT' OR NEW.equipment_model_id IS DISTINCT FROM OLD.equipment_model_id)
     AND NOT EXISTS (SELECT FROM public.equipment_models e WHERE e.id = NEW.equipment_model_id
                     AND (e.contributed_by IS NULL OR e.contributed_by = NEW.tenant_id)) THEN
    RAISE EXCEPTION 'equipment model % is not available to this tenant', NEW.equipment_model_id
      USING ERRCODE = 'foreign_key_violation';
  END IF;
  RETURN NEW;
END
$$;
-- +goose StatementEnd
CREATE TRIGGER assets_visible_equipment_model BEFORE INSERT OR UPDATE OF equipment_model_id ON public.assets
  FOR EACH ROW EXECUTE FUNCTION public.check_visible_equipment_model();
CREATE TRIGGER document_models_visible_equipment_model BEFORE INSERT OR UPDATE OF equipment_model_id ON public.document_models
  FOR EACH ROW EXECUTE FUNCTION public.check_visible_equipment_model();

-- Offboarding deletes the tenant row last; its private contributions go with it.
-- +goose StatementBegin
CREATE FUNCTION public.delete_tenant_catalogue_contributions() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  DELETE FROM public.equipment_models WHERE contributed_by = OLD.id;
  RETURN OLD;
END
$$;
-- +goose StatementEnd
CREATE TRIGGER tenants_delete_catalogue_contributions AFTER DELETE ON public.tenants
  FOR EACH ROW EXECUTE FUNCTION public.delete_tenant_catalogue_contributions();

-- +goose Down
DROP TRIGGER tenants_delete_catalogue_contributions ON public.tenants;
DROP FUNCTION public.delete_tenant_catalogue_contributions();
DROP TRIGGER document_models_visible_equipment_model ON public.document_models;
DROP TRIGGER assets_visible_equipment_model ON public.assets;
DROP FUNCTION public.check_visible_equipment_model();
DROP INDEX public.equipment_models_tenant_family;
DROP INDEX public.equipment_models_operator_family;
ALTER TABLE public.equipment_models ADD CONSTRAINT equipment_models_manufacturer_id_family_key UNIQUE (manufacturer_id, family);
DROP POLICY catalogue_contribute ON public.equipment_models;
DROP POLICY catalogue_read ON public.equipment_models;
ALTER TABLE public.equipment_models DISABLE ROW LEVEL SECURITY;
