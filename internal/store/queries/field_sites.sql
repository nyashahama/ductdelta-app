-- name: GetFieldSite :one
SELECT * FROM sites WHERE id = $1;

-- name: LockFieldSite :one
SELECT * FROM sites WHERE id = $1 FOR UPDATE;

-- name: InsertFieldSite :one
INSERT INTO sites (id, tenant_id, name, address, create_fingerprint)
VALUES ($1, $2, $3, $4, $5) ON CONFLICT (id) DO NOTHING
RETURNING *;

-- name: ListFieldSites :many
SELECT * FROM sites
WHERE (sqlc.narg(before_id)::uuid IS NULL OR id < sqlc.narg(before_id))
  AND (sqlc.arg(query)::text = '' OR strpos(lower(name), lower(sqlc.arg(query))) > 0
    OR strpos(lower(coalesce(address, '')), lower(sqlc.arg(query))) > 0)
ORDER BY id DESC
LIMIT sqlc.arg(page_size)::bigint;

-- name: PatchFieldSite :one
UPDATE sites
SET name = coalesce(sqlc.narg(name), sites.name),
    address = CASE WHEN sqlc.arg(set_address)::boolean THEN sqlc.narg(address) ELSE sites.address END
WHERE id = sqlc.arg(id)
RETURNING *;
