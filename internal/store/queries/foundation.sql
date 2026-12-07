-- name: SetTenant :exec
SELECT pg_catalog.set_config('app.tenant_id', sqlc.arg(tenant_id)::text, true);
