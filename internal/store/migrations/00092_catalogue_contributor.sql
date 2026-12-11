-- +goose Up

-- Tenant contributions stay visible in the shared catalogue, but automatic
-- matching considers only operator entries and the matching tenant's own. The
-- column has no foreign key: an offboarded tenant's entries remain listed and
-- never match again. Existing rows predate attribution and stay operator rows.
ALTER TABLE public.equipment_models ADD COLUMN contributed_by uuid DEFAULT public.current_tenant();

-- The runtime role cannot choose the contributor: the default records its tenant.
REVOKE INSERT ON public.equipment_models FROM ductdelta_app;
GRANT INSERT (id, manufacturer_id, family, model_pattern, kind) ON public.equipment_models TO ductdelta_app;

-- +goose Down
REVOKE INSERT (id, manufacturer_id, family, model_pattern, kind) ON public.equipment_models FROM ductdelta_app;
GRANT INSERT ON public.equipment_models TO ductdelta_app;
ALTER TABLE public.equipment_models DROP COLUMN contributed_by;
