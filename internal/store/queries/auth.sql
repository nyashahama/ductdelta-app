-- name: InsertIssuedCode :one
INSERT INTO auth_codes (email, code_hash, requested_ip, expires_at, sign_in_user_id, created_at, known_device)
VALUES (sqlc.arg(email), sqlc.arg(code_hash), sqlc.narg(requested_ip), clock_timestamp() + interval '10 minutes', sqlc.narg(sign_in_user_id), clock_timestamp(), sqlc.arg(known_device))
RETURNING id;

-- name: RecordVerificationAttempt :exec
INSERT INTO auth_codes (email, code_hash, requested_ip, expires_at, purpose, created_at, known_device)
VALUES (sqlc.arg(email), decode(repeat('00', 32), 'hex'), sqlc.narg(requested_ip), clock_timestamp(), 'verify', clock_timestamp(), sqlc.arg(known_device));

-- name: GetLatestAuthCode :one
SELECT id, code_hash, used_at IS NULL
AND expires_at > clock_timestamp() AND attempts < 5 AND (sign_in_user_id = $2) IS TRUE AS usable
FROM auth_codes WHERE email = $1 AND purpose = 'issue'
ORDER BY created_at DESC, id DESC LIMIT 1 FOR UPDATE;

-- name: IncrementCodeAttempts :exec
UPDATE auth_codes SET attempts = attempts + 1 WHERE id = $1;

-- name: MarkCodeUsed :exec
UPDATE auth_codes SET used_at = clock_timestamp() WHERE id = $1;

-- name: InsertAuthSession :one
INSERT INTO auth_sessions (tenant_id, user_id, token_hash, kind, user_agent, expires_at, absolute_expires_at)
VALUES (sqlc.arg(tenant_id), sqlc.arg(user_id), sqlc.arg(token_hash), sqlc.arg(kind), NULLIF(sqlc.arg(user_agent)::text, ''),
now() + CASE WHEN sqlc.arg(kind) = 'cookie' THEN interval '12 hours' ELSE interval '30 days' END,
now() + CASE WHEN sqlc.arg(kind) = 'cookie' THEN interval '7 days' ELSE interval '90 days' END)
RETURNING id, expires_at;

-- name: LockSignInEmail :exec
SELECT pg_advisory_xact_lock(2011, hashtext($1));

-- name: LockSignInIP :exec
SELECT pg_advisory_xact_lock(2012, hashtext($1));

-- name: SignInRateLimit :one
WITH cutoff AS (SELECT clock_timestamp() AS at),
e AS (SELECT count(*) AS n, extract(epoch FROM min(created_at) + interval '1 hour' - (SELECT at FROM cutoff)) AS wait
FROM auth_codes c WHERE c.email = sqlc.arg(email) AND c.purpose = sqlc.arg(purpose) AND c.known_device = sqlc.arg(known_device)
AND c.created_at > (SELECT at FROM cutoff) - interval '1 hour'),
p AS (SELECT count(*) AS n, extract(epoch FROM min(created_at) + interval '1 hour' - (SELECT at FROM cutoff)) AS wait
FROM auth_codes c WHERE c.requested_ip = sqlc.narg(requested_ip) AND c.purpose = sqlc.arg(purpose) AND c.created_at > (SELECT at FROM cutoff) - interval '1 hour')
SELECT e.n AS email_count, p.n AS ip_count, coalesce(e.wait, 0)::float8 AS email_wait, coalesce(p.wait, 0)::float8 AS ip_wait FROM e, p;

-- name: FindSignInIdentity :one
SELECT tenant_id::uuid, user_id::uuid FROM find_sign_in_user(sqlc.arg(email)::citext);

-- name: LockSignInProfile :one
SELECT u.id AS user_id, u.email::text AS email, u.name AS user_name, u.role, u.active, u.version, t.id AS tenant_id, t.name AS tenant_name, t.time_zone, t.unit_system
FROM users u JOIN tenants t ON t.id = u.tenant_id
WHERE u.id = $1 AND u.email = $2 AND u.active AND t.status = 'active' FOR UPDATE OF u;

-- name: InsertIdentityAudit :exec
INSERT INTO audit_log (tenant_id, user_id, action, subject_type, subject_id, request_id, detail)
VALUES (sqlc.arg(tenant_id), sqlc.arg(user_id), sqlc.arg(action), sqlc.arg(subject_type), sqlc.arg(subject_id), NULLIF(sqlc.arg(request_id)::text, ''), sqlc.arg(detail));

-- name: ResolveSessionIdentity :one
SELECT session_id::uuid, tenant_id::uuid, user_id::uuid, kind::text
FROM resolve_auth_session(sqlc.arg(token_hash)::bytea);

-- name: GetSessionProfile :one
SELECT u.id AS user_id, u.email::text AS email, u.name AS user_name, u.role, u.active, u.version, t.id AS tenant_id, t.name AS tenant_name, t.time_zone, t.unit_system
FROM auth_sessions s JOIN users u ON u.tenant_id = s.tenant_id AND u.id = s.user_id
JOIN tenants t ON t.id = u.tenant_id
WHERE s.id = sqlc.arg(session_id) AND u.id = sqlc.arg(user_id) AND u.active AND t.status = 'active'
AND s.revoked_at IS NULL AND s.expires_at > clock_timestamp() AND s.absolute_expires_at > clock_timestamp();

-- name: RefreshAuthSession :one
WITH touched AS (
UPDATE auth_sessions s
SET last_seen_at = now(),
expires_at = least(absolute_expires_at,
now() + CASE WHEN kind = 'cookie' THEN interval '12 hours' ELSE interval '30 days' END)
WHERE s.id = $1 AND s.revoked_at IS NULL AND s.expires_at > clock_timestamp()
AND last_seen_at <= now() - CASE WHEN kind = 'cookie' THEN interval '15 minutes' ELSE interval '1 hour' END
RETURNING expires_at)
SELECT expires_at FROM touched
UNION ALL
SELECT s.expires_at FROM auth_sessions s WHERE s.id = $1 AND revoked_at IS NULL
AND expires_at > clock_timestamp() AND NOT EXISTS (SELECT FROM touched);

-- name: ListAuthDevices :many
SELECT id, kind, user_agent, created_at, last_seen_at
FROM auth_sessions WHERE user_id = $1 AND revoked_at IS NULL AND expires_at > now()
ORDER BY id DESC;

-- name: RevokeAuthDevice :execrows
UPDATE auth_sessions SET revoked_at = now()
WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL AND expires_at > now();

-- name: ListTenantUsers :many
SELECT *
FROM users WHERE (sqlc.narg(before_id)::uuid IS NULL OR id < sqlc.narg(before_id)::uuid) ORDER BY id DESC LIMIT sqlc.arg(page_size)::bigint;

-- name: InsertInvitedUser :one
INSERT INTO users (id, tenant_id, email, name, role)
VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING
RETURNING *;

-- name: GetActiveTenantName :one
SELECT name FROM tenants WHERE id = $1 AND status = 'active';

-- name: GetIdentityUser :one
SELECT * FROM users WHERE id = $1;

-- name: HasInvitationFingerprint :one
SELECT EXISTS (SELECT 1 FROM audit_log WHERE subject_type = 'user'
AND subject_id = $1 AND action = 'user_invited' AND detail->>'request_hash' = sqlc.arg(request_hash)::text);

-- name: LockIdentityUser :one
SELECT * FROM users WHERE id = $1 FOR UPDATE;

-- name: UpdateIdentityUser :one
UPDATE users SET name = $2, role = $3, active = $4,
deactivated_at = CASE WHEN $4 THEN NULL ELSE coalesce(deactivated_at, now()) END
WHERE id = $1 AND (NOT $4 OR anonymized_at IS NULL)
RETURNING *;

-- name: RevokeUserSessions :exec
UPDATE auth_sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL;

-- name: InvalidateUserCodes :exec
UPDATE auth_codes SET used_at = now()
WHERE email = $1 AND purpose = 'issue' AND sign_in_user_id = $2 AND used_at IS NULL;

-- name: LockActiveTenantAdmins :many
SELECT u.id FROM users u JOIN tenants t ON t.id = u.tenant_id
WHERE u.active AND u.role = 'admin' AND t.status = 'active' ORDER BY u.id FOR UPDATE OF u;

-- Rejected invites are recorded without a subject; the window spans 24 hours.
-- name: RecentInviteRejections :one
SELECT count(*) AS rejected,
coalesce(extract(epoch FROM min(at) + interval '24 hours' - clock_timestamp()), 0)::float8 AS wait
FROM audit_log
WHERE tenant_id = current_tenant() AND subject_type = 'user' AND subject_id IS NULL
AND action = 'user_invite_rejected' AND at > clock_timestamp() - interval '24 hours';
