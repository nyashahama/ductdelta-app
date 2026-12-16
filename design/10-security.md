# 10 Security and privacy

## Identity

- Email one-time codes (UC1): 6 digits from a CSPRNG, stored as `HMAC-SHA256(AUTH_CODE_SECRET, code)`
  (32 bytes, constant-time compare — prevents offline brute-force of the 10^6 space from a DB dump),
  10-minute expiry, single use, 5 attempts, 5 codes/hour per email and 20/hour per IP.
  A successful sign-in also gives the device an HMAC-signed proof bound to the address
  (90 days; an HttpOnly `dd_device` cookie on the web, `device_proof` on mobile). Code
  requests and verifications carrying a valid proof count against a separate 5/hour
  per-email budget, so someone who floods an address cannot lock its own devices out.
  The proof grants no access by itself.
  A newly issued code supersedes earlier codes. Issued codes are bound to the active
  user and invalidated on deactivation. The queued email holds an AES-GCM sealed
  code with a key derived from `AUTH_CODE_SECRET`. Only the email worker opens it.
- Tokens: 256-bit random, stored as SHA-256 hashes.
  - Bearer (mobile): 30 days sliding, **90 days absolute maximum** (`absolute_expires_at`).
  - Cookie (web): 12 hours sliding, **7 days absolute maximum**, `HttpOnly; Secure; SameSite=Lax`.
  - Sliding-window extension throttled to at most once per 15 min (web) or 1 hour (mobile) to avoid DB writes on every read.
- CSRF (web cookie auth only): session-bound HMAC token delivered in HTML `<meta>` / hidden form input and required via `X-CSRF-Token` on every state-changing request (`POST`, `PATCH`, `DELETE`). Not required for Bearer-authenticated mobile API requests.
- Deactivation revokes every session at once. Sign-out revokes the current one.
- Later: SSO (OIDC) for larger customers; passkeys.

## Authorization

| Action | Tech | Lead | Admin |
|---|---|---|---|
| View and create own jobs; run sessions; flag/feedback steps; close own jobs | ✓ | ✓ | ✓ |
| Cancel own job without a session; abandon own session; close own job without a session; sign out own devices | ✓ | ✓ | ✓ |
| View asset history, sites, assets, equipment models | ✓ | ✓ | ✓ |
| Create sites, create and correct assets while identifying a unit (UC4) | ✓ | ✓ | ✓ |
| View all jobs and sessions in tenant | — | ✓ | ✓ |
| Request or cancel help on own visit | ✓ | ✓ | ✓ |
| Read and answer an assigned question | — | Recipient only | Recipient only |
| Search library, view pages | ✓ | ✓ | ✓ |
| Edit existing sites; add equipment models to catalogue | — | ✓ | ✓ |
| Upload, edit, retry, delete documents | — | ✓ | ✓ |
| Edit own fix record (24 h, unreviewed) | ✓ | ✓ | ✓ |
| Edit any fix record, review, override outcome, reopen job | — | ✓ | ✓ |
| Manage users and roles | — | — | ✓ |
| Import CSV, request/download tenant exports, offboarding | — | — | ✓ |

**Where it is enforced**
1. Middleware authenticates and loads user, role and tenant.
2. Each handler calls `auth.Require(user, action, resource)` against the table above
   (one policy table in code, unit-tested per row). An end-to-end test
   (`cmd/server/authorization_test.go`) signs in one user per role against the running
   server and checks that every lead- or admin-only API route and page returns 403 to
   lower roles and admits permitted ones. Add new restricted routes to it.
3. Every transaction sets `app.tenant_id`; Postgres RLS blocks cross-tenant access even
   if a handler is wrong. Tests prove it: as tenant A, every read and write of tenant B
   IDs returns not found.
4. Object keys are `t/{tenant_id}/…`; presigned URLs are issued only after the same
   checks and expire in 10 minutes.
5. Previewing a visit photo requires access to the session. Resolve the
   attachment from the saved event and check its author. Previewing a
   nameplate requires access to the unit. Resolve its confirmed reference
   from the unit itself. Check the tenant, original uploader, reference
   and digest. Serve only re-encoded pixels, with no redirect to storage
   and no shared or persistent preview cache.

## Sensitive data

| Data | Why needed | Protection |
|---|---|---|
| Names, emails of users | Sign-in, attribution | Access by tenant; anonymized after removal |
| Customer site names and addresses | Find the unit | Tenant-scoped; minimum fields |
| Photos (nameplates, equipment) | Identification, evidence | Location metadata stripped; techs told not to photograph people; tenant-scoped |
| Audio | Voice input | Deleted after 90 days |
| Manuals | Diagnosis | Tenant-scoped; never shared across tenants |
| Fix records, session logs | The product and the dataset | Tenant-scoped; cross-tenant use only with consent and anonymization (later) |

Not collected: payment cards, passwords, government IDs, precise device location.

**Data sent to providers:** only what a request needs. Anthropic, Voyage and Deepgram
are listed as sub-processors in the customer data-processing agreement; their data-use
and retention terms are confirmed when contracting and recorded here.

## LLM-specific risks

- **Prompt injection from content:** manual text, photos and transcripts are untrusted.
  They are passed as data in tool results, never concatenated into the system prompt.
  The model has no tools that change records or reach the network; it can only read
  the tenant's library and history. Every output is validated by domain code (07).
- **Cross-tenant leakage:** tools run with the session's tenant context through RLS;
  prompts never include another tenant's data.
- **Harmful advice:** the safety rules in 07 apply to every card regardless of what
  the model returned.

Addresses are unique across tenants because sign-in has no tenant picker, so an
invite rejected with 409 shows the address is in use elsewhere. Each rejection is
audited, and after 10 in 24 hours every invite from that tenant returns 429 until
the window passes, whatever the address, so the cap reveals nothing further.

## Audit records

`audit_log` (append-only) records: sign-in, failed sign-in bursts, sign-out,
user/role changes, rejected invites (with the address), document upload/delete, fix-record edits (changed fields),
reviews and outcome overrides, job reopen, CSV imports, data exports, tenant
deletion steps, and support access to a tenant. Each entry has who, what, which
record, when and the request ID. Retained 2 years.

Manual registrations, deletions, CSV imports and exports commit the audit entry in
the same transaction as the state change and its queued work. The entry carries
the request ID returned to the caller. A repeated request that makes no change
keeps the original entry. Registering a duplicate manual for another equipment
model records the canonical document ID and only the newly added model IDs.

## Secure development practices (NIST SSDF SP 800-218)

| SSDF group | What we do |
|---|---|
| PO: prepare the organization | Security requirements live in this document; a security review is part of M13 and of any change to auth, RLS or uploads |
| PS: protect the software | Branch protection on `main` and `rewrite`; PRs required; secrets only in the host's secret store; secret scanning on the repo; signed release tags |
| PW: produce well-secured software | Threats below reviewed per design change; parameterized SQL only (sqlc); strict input decoding; dependencies pinned (go.sum, pnpm lock); govulncheck, golangci-lint (gosec), pnpm audit in CI; tests for every row of the authorization table and for RLS |
| RV: respond to vulnerabilities | `SECURITY.md` with a contact; Dependabot alerts triaged weekly; patch targets in 03; incidents get a written review |

## Top threats and mitigations

| Threat | Mitigation |
|---|---|
| Account takeover via email code guessing | Rate limits, attempt caps, hashed codes |
| Cross-tenant data access | RLS + handler checks + tests |
| Malicious PDF exploiting the renderer | PDFium in the worker only, as a non-root user with limits on memory and time per page; pinned and updated |
| Stolen phone | Bearer tokens revocable by admin; app data in the OS's protected storage; short session in the web app |
| Leaked provider key | Keys only in the secret store; rotated on suspicion; spend alerts (11) |
| Runaway LLM cost (abuse or bug) | Per-tenant daily token budget; alert at 80%; hard stop at 150% with degraded mode |
