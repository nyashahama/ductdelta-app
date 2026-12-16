-- name: FieldSessionJobID :one
SELECT job_id FROM sessions WHERE id = $1;

-- name: LatestFieldSessionStatus :one
SELECT status FROM sessions WHERE job_id = $1
ORDER BY (status IN ('active', 'concluded')) DESC, created_at DESC, id DESC LIMIT 1;

-- name: CloseFieldSession :exec
UPDATE sessions
SET status = 'closed', state = sqlc.arg(state)::jsonb, last_activity_at = now(),
    pending_step_for_seq = NULL, pending_step_attempt = NULL, pending_step_lease_until = NULL
WHERE id = sqlc.arg(id);

-- name: InsertConfirmedFix :one
INSERT INTO fix_records (id, tenant_id, job_id, session_id, asset_id, symptom, fault_codes, root_cause, action,
 notes, service_result, accepted_brain_conclusion, brain_top_causes, confirmed_by, confirmed_at, editable_until, create_fingerprint)
VALUES (sqlc.arg(id), sqlc.arg(tenant_id), sqlc.arg(job_id), sqlc.narg(session_id), sqlc.arg(asset_id),
 sqlc.arg(symptom), sqlc.arg(fault_codes), sqlc.arg(root_cause), sqlc.arg(action), sqlc.narg(notes), sqlc.narg(service_result),
 sqlc.arg(accepted_brain_conclusion), sqlc.arg(brain_top_causes), sqlc.arg(confirmed_by), sqlc.arg(confirmed_at),
 sqlc.arg(confirmed_at)::timestamptz + interval '24 hours', sqlc.arg(create_fingerprint))
ON CONFLICT (id) DO NOTHING
RETURNING *;

-- name: GetConfirmedFix :one
SELECT * FROM fix_records WHERE id = $1;

-- name: LockConfirmedFix :one
SELECT * FROM fix_records WHERE id = $1 FOR UPDATE;

-- name: ListConfirmedFixes :many
SELECT * FROM fix_records
WHERE (sqlc.narg(before_id)::uuid IS NULL OR id < sqlc.narg(before_id))
  AND (sqlc.narg(reviewed)::boolean IS NULL OR (reviewed_at IS NOT NULL) = sqlc.narg(reviewed))
  AND (sqlc.arg(filter_outcome)::text = '' OR outcome = sqlc.arg(filter_outcome))
ORDER BY id DESC
LIMIT sqlc.arg(page_size)::bigint;

-- name: PutFixPart :exec
INSERT INTO parts_used (tenant_id, fix_record_id, part_number, description, quantity)
VALUES (sqlc.arg(tenant_id), sqlc.arg(fix_id), sqlc.arg(part_number),
 sqlc.narg(description), sqlc.arg(quantity)::double precision);

-- name: PutFixRefrigerant :exec
INSERT INTO refrigerant_log (tenant_id, fix_record_id, refrigerant, recovered_lb, charged_lb)
VALUES (sqlc.arg(tenant_id), sqlc.arg(fix_id), sqlc.arg(refrigerant), sqlc.arg(recovered_lb)::double precision,
 sqlc.arg(charged_lb)::double precision);

-- name: FixUnitSystem :one
SELECT unit_system FROM tenants WHERE id = $1;

-- name: DeleteFixParts :exec
DELETE FROM parts_used WHERE fix_record_id = $1;

-- name: DeleteFixRefrigerant :exec
DELETE FROM refrigerant_log WHERE fix_record_id = $1;

-- name: PatchConfirmedFix :one
UPDATE fix_records
SET root_cause = coalesce(sqlc.narg(root_cause), fix_records.root_cause),
    action = coalesce(sqlc.narg(action), fix_records.action),
    notes = CASE WHEN sqlc.arg(set_notes)::boolean THEN sqlc.narg(notes) ELSE fix_records.notes END,
    service_result = sqlc.narg(service_result),
    fault_codes = coalesce(sqlc.narg(fault_codes)::text[], fix_records.fault_codes),
    reviewed_at = CASE WHEN sqlc.arg(reset_review)::boolean THEN NULL ELSE reviewed_at END,
    reviewed_by = CASE WHEN sqlc.arg(reset_review)::boolean THEN NULL ELSE reviewed_by END,
    editable_until = CASE WHEN sqlc.arg(reset_review)::boolean THEN least(editable_until,now()) ELSE editable_until END,
    outcome = CASE WHEN sqlc.arg(reset_review)::boolean AND outcome='held' THEN 'unknown' ELSE outcome END,
    outcome_checked_at = CASE WHEN sqlc.arg(reset_review)::boolean AND outcome='held' THEN now() ELSE outcome_checked_at END
WHERE id = sqlc.arg(id)
RETURNING *;

-- name: ReviewConfirmedFix :one
UPDATE fix_records
SET reviewed_by = sqlc.arg(reviewer), reviewed_at = now(),
    outcome = coalesce(sqlc.narg(outcome), fix_records.outcome),
    outcome_source = coalesce(sqlc.narg(outcome_source), fix_records.outcome_source),
    outcome_checked_at = CASE WHEN sqlc.narg(outcome)::text IS NOT NULL THEN now() ELSE outcome_checked_at END
WHERE id = sqlc.arg(id)
RETURNING *;

-- name: ListFixPartsFor :many
SELECT fix_record_id, part_number, description, quantity::double precision AS quantity
FROM parts_used WHERE fix_record_id = ANY(sqlc.arg(ids)::uuid[]) ORDER BY fix_record_id, id;

-- name: ListFixRefrigerantFor :many
SELECT fix_record_id, refrigerant, recovered_lb::double precision AS recovered_lb, charged_lb::double precision AS charged_lb
FROM refrigerant_log WHERE fix_record_id = ANY(sqlc.arg(ids)::uuid[]) ORDER BY fix_record_id, id;

-- name: ListFixCallbacksFor :many
SELECT fix_record_id, later_job_id, days_after, related, rationale, decided_by
FROM callbacks WHERE fix_record_id = ANY(sqlc.arg(ids)::uuid[]) ORDER BY fix_record_id, days_after, id;

-- name: FixAssetSummaries :many
SELECT id, manufacturer_text, model_text, serial FROM assets WHERE id = ANY(sqlc.arg(ids)::uuid[]);

-- name: FixReportContext :many
-- A reopening need not edit the report. Compare with all reports on the
-- closed job, including those outside this page or review filter.
SELECT f.id,
       COALESCE((SELECT r.team_note FROM fix_reviews r
                 WHERE r.fix_record_id = f.id ORDER BY r.fix_version DESC LIMIT 1), '')::text AS team_note,
       (j.status = 'closed' AND j.asset_id IS NOT DISTINCT FROM f.asset_id
        AND f.id = (SELECT other.id FROM fix_records other
                    WHERE other.tenant_id = f.tenant_id AND other.job_id = f.job_id
                    ORDER BY other.confirmed_at DESC, other.id DESC LIMIT 1))::boolean AS current_for_job
FROM fix_records f JOIN jobs j ON j.tenant_id = f.tenant_id AND j.id = f.job_id
WHERE f.id = ANY(sqlc.arg(ids)::uuid[]);
