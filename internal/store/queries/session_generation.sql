-- name: GetSessionPromptContext :one
SELECT c.asset_id, c.equipment_model_id, s.started_by, c.context
FROM session_prompt_contexts c JOIN sessions s ON s.tenant_id = c.tenant_id AND s.id = c.session_id
WHERE c.tenant_id = sqlc.arg(tenant_id) AND c.session_id = sqlc.arg(session_id);

-- name: CaptureLegacySessionPromptContext :exec
SELECT capture_session_prompt_context(sqlc.arg(tenant_id)::uuid, sqlc.arg(session_id)::uuid, true);
