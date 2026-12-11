-- name: RecordFirstDeliveryClaim :one
INSERT INTO email_deliveries (reference, payload_fingerprint, provider_scope, provider, status)
VALUES ($1, $2, $3, $4, $5)
ON CONFLICT (reference) DO NOTHING
RETURNING *;

-- name: LockEmailDelivery :one
SELECT sqlc.embed(email_deliveries),
  updated_at > clock_timestamp() - interval '30 seconds' AS active_claim,
  started_at <= clock_timestamp() - interval '24 hours' AS dedup_expired
FROM email_deliveries WHERE reference = $1 FOR UPDATE;

-- name: AdvanceEmailDeliveryClaim :one
UPDATE email_deliveries
SET provider = sqlc.arg(provider), provider_scope = sqlc.arg(provider_scope), status = 'sending',
    attempt_id = uuidv7(), updated_at = clock_timestamp()
WHERE reference = sqlc.arg(reference)
RETURNING attempt_id;

-- name: HoldEmailDelivery :exec
UPDATE email_deliveries SET status = 'held', updated_at = clock_timestamp()
WHERE reference = $1;

-- name: FinishEmailDeliveryClaim :execrows
UPDATE email_deliveries
SET status = sqlc.arg(status), provider_message_id = sqlc.narg(provider_message_id),
    updated_at = clock_timestamp()
WHERE reference = sqlc.arg(reference) AND attempt_id = sqlc.arg(attempt_id) AND status = 'sending';

-- name: ReadEmailDelivery :one
SELECT * FROM email_deliveries WHERE reference = $1;

-- name: ReconcileEmailAcceptance :execrows
UPDATE email_deliveries
SET status = 'accepted', provider_message_id = sqlc.arg(provider_message_id),
    reconciled_at = clock_timestamp(), updated_at = clock_timestamp()
WHERE reference = sqlc.arg(reference) AND provider = sqlc.arg(provider)
  AND (status IN ('held', 'dedup_retry')
    OR (status = 'sending' AND updated_at <= clock_timestamp() - interval '30 seconds'));
