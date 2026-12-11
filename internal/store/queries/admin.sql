-- name: ProvisionTenant :one
INSERT INTO tenants (name, time_zone, unit_system, llm_daily_budget_usd)
VALUES ($1,$2,$3,sqlc.arg(budget)::text::numeric) RETURNING id;

-- name: ProvisionFirstAdmin :one
INSERT INTO users (tenant_id,email,name,role) VALUES ($1,$2,$3,'admin') RETURNING id;

-- name: AdminTenantLock :one
SELECT name, status FROM tenants WHERE id=$1 FOR UPDATE;

-- name: MarkTenantOffboarding :exec
UPDATE tenants SET status='offboarding' WHERE id=$1;

-- name: RevokeTenantSessions :exec
UPDATE auth_sessions SET revoked_at=now() WHERE tenant_id=$1 AND revoked_at IS NULL;

-- name: AuditTenantAdminAction :exec
INSERT INTO audit_log(tenant_id,action,subject_type,subject_id) VALUES($1,$2,'tenant',$1);

-- name: SeedManufacturer :exec
INSERT INTO manufacturers(name) VALUES($1) ON CONFLICT(name) DO NOTHING;

-- name: SeedEquipmentModel :exec
INSERT INTO equipment_models(manufacturer_id,family,model_pattern,kind)
SELECT id,sqlc.arg(family)::text,sqlc.arg(model_pattern)::text,sqlc.arg(kind)::text FROM manufacturers WHERE name=sqlc.arg(manufacturer)
ON CONFLICT(manufacturer_id,family) WHERE contributed_by IS NULL DO NOTHING;
