-- name: GetFieldJob :one
SELECT * FROM jobs WHERE id = $1;

-- name: InsertFieldJob :one
INSERT INTO jobs (id, tenant_id, asset_id, assigned_to, created_by, reported_fault, create_fingerprint, external_ref)
VALUES (sqlc.arg(id), sqlc.arg(tenant_id), sqlc.narg(asset_id), sqlc.arg(assigned_to),
        sqlc.arg(created_by), sqlc.narg(reported_fault), sqlc.arg(create_fingerprint), sqlc.narg(external_ref))
ON CONFLICT DO NOTHING
RETURNING *;

-- name: FieldAssetExists :one
SELECT EXISTS (SELECT 1 FROM assets WHERE id = sqlc.arg(id));

-- name: ActiveFieldAssignee :one
SELECT EXISTS (SELECT 1 FROM users WHERE id = sqlc.arg(user_id) AND active FOR SHARE);

-- name: FieldJobAssignees :many
SELECT j.id AS job_id, u.id, u.name, u.active
FROM jobs j JOIN users u ON u.tenant_id=j.tenant_id AND u.id=j.assigned_to
WHERE j.id=ANY(sqlc.arg(job_ids)::uuid[]);

-- name: ListFieldJobs :many
WITH ranked AS (
  SELECT jobs.*,
    (CASE WHEN sqlc.arg(job_view)::text IN ('day', 'history') THEN coalesce(jobs.closed_at, jobs.opened_at)
          ELSE jobs.opened_at END)::timestamptz AS sort_time,
    CASE
      WHEN sqlc.arg(job_view)::text = 'day' AND jobs.status = 'in_progress' THEN 0
      WHEN sqlc.arg(job_view)::text = 'day' AND jobs.status = 'open' THEN 1
      WHEN jobs.status IN ('open', 'in_progress')
        AND (jobs.opened_at AT TIME ZONE tenants.time_zone)::date = (now() AT TIME ZONE tenants.time_zone)::date THEN 0
      WHEN jobs.status IN ('open', 'in_progress') THEN 1
      ELSE 2
    END::integer AS priority
  FROM jobs JOIN tenants ON tenants.id = jobs.tenant_id
  WHERE (sqlc.narg(owner_id)::uuid IS NULL OR coalesce(jobs.assigned_to, jobs.created_by) = sqlc.narg(owner_id))
    AND (sqlc.narg(asset_filter)::uuid IS NULL OR jobs.asset_id = sqlc.narg(asset_filter))
    AND (sqlc.arg(status_filter)::text = '' OR jobs.status = sqlc.arg(status_filter))
    AND (NOT sqlc.arg(active_only)::boolean OR jobs.status IN ('open', 'in_progress'))
    AND (sqlc.arg(job_view)::text <> 'history' OR jobs.status IN ('closed', 'cancelled'))
    AND (sqlc.arg(query)::text = ''
      OR strpos(lower(jobs.reported_fault), lower(sqlc.arg(query))) > 0
      OR strpos(lower(jobs.external_ref), lower(sqlc.arg(query))) > 0
      OR EXISTS (
        SELECT FROM users u WHERE u.tenant_id = jobs.tenant_id AND u.id = jobs.assigned_to
          AND strpos(lower(u.name), lower(sqlc.arg(query))) > 0
      )
      OR EXISTS (
        SELECT FROM assets a JOIN sites s ON s.tenant_id = a.tenant_id AND s.id = a.site_id
        WHERE a.tenant_id = jobs.tenant_id AND a.id = jobs.asset_id
          AND (strpos(lower(s.name), lower(sqlc.arg(query))) > 0
            OR strpos(lower(s.address), lower(sqlc.arg(query))) > 0
            OR strpos(lower(a.manufacturer_text || ' ' || a.model_text), lower(sqlc.arg(query))) > 0
            OR strpos(lower(a.serial), lower(sqlc.arg(query))) > 0)
      ))
)
SELECT ranked.*
FROM ranked
WHERE sqlc.narg(cursor_id)::uuid IS NULL
   OR priority > sqlc.arg(cursor_priority)::integer
   OR (priority = sqlc.arg(cursor_priority) AND (sort_time, id) < (sqlc.narg(cursor_time)::timestamptz, sqlc.narg(cursor_id)))
ORDER BY priority, sort_time DESC, id DESC
LIMIT sqlc.arg(page_size)::bigint;

-- name: LockFieldJob :one
SELECT * FROM jobs WHERE id = $1 FOR UPDATE;

-- name: CountJobSessions :one
SELECT count(*) FROM sessions WHERE job_id = $1;

-- name: JobAssignmentLocked :one
SELECT (EXISTS (SELECT 1 FROM sessions WHERE sessions.job_id = sqlc.arg(job_id))
    OR EXISTS (SELECT 1 FROM fix_records WHERE fix_records.job_id = sqlc.arg(job_id)))::boolean AS locked;

-- name: JobEquipmentLocked :one
SELECT (EXISTS (SELECT 1 FROM sessions WHERE sessions.job_id = sqlc.arg(job_id) AND status <> 'abandoned')
    OR EXISTS (SELECT 1 FROM fix_records WHERE fix_records.job_id = sqlc.arg(job_id))
    OR EXISTS (SELECT 1 FROM job_follow_ups f JOIN jobs j ON j.id = f.job_id
               WHERE f.job_id = sqlc.arg(job_id) AND f.retired_at IS NULL AND j.asset_id IS NOT NULL))::boolean AS locked;

-- name: SetJobStatus :one
UPDATE jobs
SET status = sqlc.arg(status), closed_at = sqlc.narg(closed_at)
WHERE id = sqlc.arg(id)
RETURNING *;

-- name: PatchFieldJob :one
UPDATE jobs
SET asset_id = coalesce(sqlc.narg(asset_id), jobs.asset_id),
    assigned_to = coalesce(sqlc.narg(assignee), jobs.assigned_to),
    reported_fault = coalesce(sqlc.narg(reported_fault), jobs.reported_fault)
WHERE id = sqlc.arg(id)
RETURNING *;

-- name: FieldJobSessionHeaders :many
SELECT DISTINCT ON (s.job_id) s.id, s.job_id, s.status, s.created_at,
  (SELECT count(*) FROM session_events e WHERE e.session_id = s.id AND e.kind = 'step_card') AS step_count
FROM sessions s WHERE s.job_id = ANY(sqlc.arg(job_ids)::uuid[])
ORDER BY s.job_id, (s.status IN ('active', 'concluded')) DESC, s.created_at DESC, s.id DESC;

-- name: FieldJobEndedDiagnoses :many
SELECT s.job_id, s.id, ending.created_at AS ended_at,
  CASE WHEN ending.payload->>'reason' IN ('fixed_without_app', 'wrong_asset', 'escalated', 'other', 'idle_timeout')
    THEN ending.payload->>'reason' ELSE '' END::text AS reason,
  EXISTS (
    SELECT 1 FROM session_events risk WHERE risk.session_id = s.id AND
      ((risk.kind = 'skip' AND risk.payload->>'reason' = 'unsafe') OR
       (risk.kind = 'feedback' AND risk.payload->>'reason' = 'unsafe_suggestion'))
  ) AS safety_reported
FROM sessions s
JOIN LATERAL (
  SELECT e.created_at, e.payload FROM session_events e
  WHERE e.session_id = s.id AND e.kind = 'abandoned'
  ORDER BY e.seq DESC LIMIT 1
) ending ON true
WHERE s.job_id = ANY(sqlc.arg(job_ids)::uuid[]) AND s.status = 'abandoned'
ORDER BY s.job_id, ending.created_at DESC, s.id DESC;

-- name: FieldJobFixIDs :many
SELECT job_id, id FROM fix_records WHERE job_id = ANY(sqlc.arg(job_ids)::uuid[])
ORDER BY job_id, confirmed_at DESC, id DESC;
