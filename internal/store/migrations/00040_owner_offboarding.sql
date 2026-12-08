-- +goose Up
-- Only the owner CLI may finalize offboarding after object removal.
REVOKE EXECUTE ON FUNCTION public.delete_tenant(uuid) FROM ductdelta_app;

-- +goose Down
GRANT EXECUTE ON FUNCTION public.delete_tenant(uuid) TO ductdelta_app;
