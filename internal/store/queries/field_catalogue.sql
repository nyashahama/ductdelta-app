-- name: ListEquipmentCatalogue :many
SELECT e.id, m.name::text AS manufacturer, e.family, e.model_pattern, e.kind
FROM equipment_models e JOIN manufacturers m ON m.id = e.manufacturer_id
WHERE sqlc.arg(query)::text = ''
   OR strpos(lower(m.name::text), lower(sqlc.arg(query))) > 0
   OR strpos(lower(e.family), lower(sqlc.arg(query))) > 0
ORDER BY m.name, e.family, e.id
LIMIT 100;

-- name: CatalogueManufacturer :one
SELECT id FROM manufacturers WHERE name = sqlc.arg(name);

-- name: InsertCatalogueManufacturer :exec
INSERT INTO manufacturers (name) VALUES ($1) ON CONFLICT (name) DO NOTHING;

-- A family already visible to the tenant (an operator entry or its own) is
-- not contributed again.
-- name: InsertCatalogueModel :one
INSERT INTO equipment_models (id, manufacturer_id, family, model_pattern, kind)
SELECT sqlc.arg(id), sqlc.arg(manufacturer_id), sqlc.arg(family), sqlc.arg(model_pattern), sqlc.arg(kind)
WHERE NOT EXISTS (SELECT 1 FROM equipment_models
                  WHERE manufacturer_id = sqlc.arg(manufacturer_id) AND family = sqlc.arg(family))
ON CONFLICT DO NOTHING
RETURNING id;

-- name: CatalogueModelByID :one
SELECT e.id, m.name::text AS manufacturer, e.family, e.model_pattern, e.kind
FROM equipment_models e JOIN manufacturers m ON m.id = e.manufacturer_id
WHERE e.id = sqlc.arg(id);

-- name: CatalogueModelByFamily :one
SELECT e.id, m.name::text AS manufacturer, e.family, e.model_pattern, e.kind
FROM equipment_models e JOIN manufacturers m ON m.id = e.manufacturer_id
WHERE e.manufacturer_id = sqlc.arg(manufacturer_id) AND e.family = sqlc.arg(family);

-- Automatic matching ignores other tenants' contributions.
-- name: CatalogueModelsForManufacturer :many
SELECT e.id, m.name::text AS manufacturer, e.family, e.model_pattern, e.kind
FROM equipment_models e JOIN manufacturers m ON m.id = e.manufacturer_id
WHERE m.name = sqlc.arg(manufacturer)
  AND (e.contributed_by IS NULL OR e.contributed_by = current_tenant())
ORDER BY e.family, e.id;
