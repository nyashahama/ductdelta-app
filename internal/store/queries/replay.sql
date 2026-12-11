-- name: LockMutation :exec
SELECT pg_advisory_xact_lock(hashtextextended(sqlc.arg(scope)::text, 0));

-- name: ReadMutation :one
SELECT request_hash, status_code, response FROM idempotency_keys WHERE key = $1;

-- name: RecordMutation :exec
INSERT INTO idempotency_keys(tenant_id,key,request_hash,status_code,response) VALUES($1,$2,$3,$4,$5);
