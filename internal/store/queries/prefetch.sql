-- name: PrefetchAssetModel :one
SELECT equipment_model_id FROM assets WHERE id = $1 FOR SHARE;

-- name: PrefetchManualPages :many
SELECT p.id,p.document_id,d.title,p.number,coalesce(p.kind,'other')::text AS kind,
 coalesce(p.text,'')::text AS text,coalesce(p.image_key,'')::text AS image_key,p.warnings
FROM pages p JOIN documents d ON d.id=p.document_id
WHERE p.status='done' AND d.status<>'failed' AND EXISTS(
 SELECT 1 FROM assets a JOIN document_models m ON a.equipment_model_id=m.equipment_model_id
 WHERE a.id=ANY(sqlc.arg(asset_ids)::uuid[]) AND m.document_id=p.document_id
) ORDER BY d.title,p.document_id,p.number;

-- name: PrefetchFaultCodes :many
SELECT f.id,f.code,f.meaning,f.probable_causes,p.id AS page_id,p.number,d.id AS document_id,d.title
FROM fault_codes f JOIN pages p ON p.id=f.page_id JOIN documents d ON d.id=p.document_id
WHERE p.status='done' AND d.status<>'failed' AND p.id=ANY(sqlc.arg(page_ids)::uuid[])
ORDER BY f.code,d.title,p.number,f.id;

-- name: PrefetchParts :many
SELECT r.id,r.part_number,r.description,p.id AS page_id,p.number,d.id AS document_id,d.title
FROM parts r JOIN pages p ON p.id=r.page_id JOIN documents d ON d.id=p.document_id
WHERE p.status='done' AND d.status<>'failed' AND p.id=ANY(sqlc.arg(page_ids)::uuid[])
ORDER BY r.part_number,d.title,p.number,r.id;
