-- name: InsertFieldAsset :one
INSERT INTO assets (id, tenant_id, site_id, equipment_model_id, manufacturer_text, model_text,
  serial, refrigerant, voltage, installed_on, nameplate_photo_key, create_fingerprint)
VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
ON CONFLICT DO NOTHING
RETURNING id;

-- name: GetFieldAsset :one
SELECT sqlc.embed(assets), s.name AS site_name, s.address AS site_address, s.version AS site_version,
  coalesce(m.name::text, '')::text AS manufacturer, coalesce(e.family, '') AS family, coalesce(e.kind, '') AS kind,
  EXISTS (SELECT FROM document_models dm JOIN documents d ON d.tenant_id = dm.tenant_id AND d.id = dm.document_id
          WHERE dm.equipment_model_id = assets.equipment_model_id AND d.status IN ('ready', 'ready_with_gaps')) AS has_manuals
FROM assets JOIN sites s ON s.tenant_id = assets.tenant_id AND s.id = assets.site_id
LEFT JOIN equipment_models e ON e.id = assets.equipment_model_id
LEFT JOIN manufacturers m ON m.id = e.manufacturer_id
WHERE assets.id = sqlc.arg(id);

-- name: ListFieldAssets :many
SELECT sqlc.embed(assets), s.name AS site_name, s.address AS site_address, s.version AS site_version,
  coalesce(m.name::text, '')::text AS manufacturer, coalesce(e.family, '') AS family, coalesce(e.kind, '') AS kind,
  EXISTS (SELECT FROM document_models dm JOIN documents d ON d.tenant_id = dm.tenant_id AND d.id = dm.document_id
          WHERE dm.equipment_model_id = assets.equipment_model_id AND d.status IN ('ready', 'ready_with_gaps')) AS has_manuals
FROM assets JOIN sites s ON s.tenant_id = assets.tenant_id AND s.id = assets.site_id
LEFT JOIN equipment_models e ON e.id = assets.equipment_model_id
LEFT JOIN manufacturers m ON m.id = e.manufacturer_id
WHERE (sqlc.narg(before_id)::uuid IS NULL OR assets.id < sqlc.narg(before_id))
  AND (sqlc.narg(selected_ids)::uuid[] IS NULL OR assets.id = ANY(sqlc.narg(selected_ids)::uuid[]))
  AND (sqlc.narg(site_filter)::uuid IS NULL OR assets.site_id = sqlc.narg(site_filter))
  AND (sqlc.arg(query)::text = '' OR strpos(lower(s.name), lower(sqlc.arg(query))) > 0
    OR strpos(lower(s.address), lower(sqlc.arg(query))) > 0
    OR strpos(lower(assets.manufacturer_text), lower(sqlc.arg(query))) > 0
    OR strpos(lower(assets.model_text), lower(sqlc.arg(query))) > 0
    OR strpos(lower(coalesce(assets.serial, '')), lower(sqlc.arg(query))) > 0)
ORDER BY assets.id DESC
LIMIT sqlc.arg(page_size)::bigint;

-- name: FindAssetBySerial :one
SELECT id FROM assets WHERE lower(manufacturer_text) = lower(sqlc.arg(manufacturer)::text) AND serial = sqlc.arg(serial);

-- name: FieldEquipmentExists :one
SELECT EXISTS (SELECT 1 FROM equipment_models WHERE id = sqlc.arg(id));

-- name: ListAssetHistory :many
SELECT j.id AS job_id, j.version AS job_version, j.opened_at, j.status, j.reported_fault,
  coalesce(f.root_cause, j.resolution_notes, '')::text AS root_cause, coalesce(f.outcome, '')::text AS outcome,
  f.id AS fix_record_id, f.session_id, f.confirmed_by, coalesce(j.assigned_to, j.created_by, '00000000-0000-0000-0000-000000000000'::uuid)::uuid AS job_owner
FROM jobs j
LEFT JOIN LATERAL (
  SELECT id, root_cause, outcome, session_id, confirmed_by FROM fix_records
  WHERE job_id = j.id ORDER BY confirmed_at DESC, id DESC LIMIT 1
) f ON true
WHERE j.asset_id = sqlc.arg(asset_id)
ORDER BY j.opened_at DESC, j.id DESC;

-- name: LockFieldAsset :one
SELECT * FROM assets WHERE id = $1 FOR UPDATE;

-- name: PatchFieldAsset :exec
UPDATE assets
SET site_id = coalesce(sqlc.narg(site_id), assets.site_id),
    equipment_model_id = CASE WHEN sqlc.arg(set_equipment)::boolean THEN sqlc.narg(equipment_id) ELSE assets.equipment_model_id END,
    manufacturer_text = coalesce(sqlc.narg(manufacturer), assets.manufacturer_text),
    model_text = coalesce(sqlc.narg(model), assets.model_text),
    serial = CASE WHEN sqlc.arg(set_serial)::boolean THEN sqlc.narg(serial) ELSE assets.serial END,
    refrigerant = CASE WHEN sqlc.arg(set_refrigerant)::boolean THEN sqlc.narg(refrigerant) ELSE assets.refrigerant END,
    voltage = CASE WHEN sqlc.arg(set_voltage)::boolean THEN sqlc.narg(voltage) ELSE assets.voltage END,
    installed_on = CASE WHEN sqlc.arg(set_installed)::boolean THEN sqlc.narg(installed_on)::date ELSE assets.installed_on END
WHERE id = sqlc.arg(id);
