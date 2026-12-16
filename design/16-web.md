# 16 HTTP layer, middleware and web routes (`internal/web`)

`internal/web` serves three surfaces from one `net/http.ServeMux` (`cmd/server`):
1. **`/v1/*`** — JSON + SSE API ([openapi.yaml](openapi.yaml), [08-interfaces.md](08-interfaces.md)).
2. **`/app/*`** — I1 phone-browser field UI (server-rendered `templ` + `htmx`).
3. **`/admin/*`** — Lead and Admin back office (server-rendered `templ` + `htmx`).

Handlers parse, validate, authorize (`auth.Require`), and delegate to `internal/app`
services. Handlers never contain business logic or run SQL.

## 1. HTTP middleware stack (outermost → innermost)

Every request traverses these layers in strict order:

1. **Request ID (`requestid`):** reads `X-Request-ID` (ASCII printable ≤ 64 chars) or
   generates a UUIDv7; echoes `X-Request-ID` on response; attaches to `ctx`.
2. **Panic recovery (`recoverer`):** catches panics, logs structured stack trace with
   `request_id`, returns `500` Problem JSON (`/v1/*`) or HTML error page (`/app/*`, `/admin/*`).
3. **Structured access log & Prometheus metrics (`observe`):** records `method`, matched
   route pattern (never raw IDs), `status`, `duration_ms`, `bytes`, `request_id`,
   `tenant_id`, `user_id` (enriched after auth). Skips noisy `GET /healthz` success logs.
4. **Client IP resolution (`realip`):** trusts `Fly-Client-IP` / rightmost non-trusted hop
   in `X-Forwarded-For` **only** when `RemoteAddr` matches `TRUSTED_PROXY_CIDRS`; otherwise
   uses `RemoteAddr` directly so callers cannot spoof IP rate limits.
5. **Security headers (`sec_headers`):**
   - `X-Content-Type-Options: nosniff`
   - `X-Frame-Options: DENY`
   - `Referrer-Policy: strict-origin-when-cross-origin`
   - `Strict-Transport-Security: max-age=63072000; includeSubDomains` (when `BASE_URL` is `https://`)
   - `Content-Security-Policy` (HTML routes):
     `default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' https: data:; connect-src 'self' https:; frame-ancestors 'none'; base-uri 'self'; form-action 'self'`
     (no inline scripts; htmx loaded from `/static/htmx.min.js`).
6. **Body size cap (`maxbytes`):** wraps `r.Body` with `http.MaxBytesReader` (default
   1 MB for JSON/form requests; 2 MB for `/v1/sync`).
7. **Minimum mobile version gate (`appversion`, `/v1/*` only):** if `X-App-Version` is
   present and semver < `MIN_MOBILE_APP_VERSION`, returns `426 upgrade_required`.
8. **Authentication (`auth`, skipped on `/healthz`, `/readyz`, `/static/*`, `/v1/auth/email/*`, `/app/sign-in`):**
   - `/v1/*`: accepts `Authorization: Bearer <token>` OR `dd_session` cookie.
   - `/app/*`, `/admin/*`: accepts `dd_session` cookie; unauthenticated `GET` redirects
     `303` to `/app/sign-in?next=<safe-relative-path>` (rejecting `//` or scheme URLs to
     prevent open redirects); unauthenticated HTMX requests return `HX-Redirect: /app/sign-in`.
   - Calls `resolve_auth_session(sha256(token))`; extends sliding `expires_at` (capped at
     `absolute_expires_at`) with a guarded update at most once per 15 min (cookie) or
     1 hour (bearer). Concurrent requests recheck the throttle before writing.
   - Open session streams recheck the device, account, tenant and role when data arrives
     and at the heartbeat. Revocation closes the connection without sending further updates.
9. **CSRF verification (`csrf`):** enforced on every `POST`, `PATCH`, `DELETE` when
   authenticated via `dd_session` cookie (not required for Bearer tokens). Verifies
   `X-CSRF-Token` header or `_csrf` form field equals
   `HMAC-SHA256(AUTH_CODE_SECRET, "csrf:" + session_id)` in constant time. Rejects with
   `403 forbidden`.
10. **Rate limiter (`ratelimit`):**
    - Authenticated API/web requests: in-memory per-instance token bucket keyed by
      `user_id` — **120 req/min, burst 30** (ADR-15; simple, zero DB overhead, acceptable
      at 1–5 server instances). Returns `429 rate_limited` with `Retry-After`.
      On a full browser navigation show when to retry. For a refused form
      explain that it was never submitted and ask the user to check the
      entries and reselect any file. Never replay a submission automatically.
      Preserve problem responses for APIs, fragments and event streams.
      Each instance counts on its own, so behind N instances one user can reach
      N × 120 req/min and N × 5 streams. This bounds load, not spend: model calls are
      capped by the per-tenant daily budget in PostgreSQL, and sign-in by the limits
      below. Revisit ADR-15 before running more than five instances.
    - Sign-in endpoints (`/v1/auth/email/start`, `/v1/auth/email/verify`, `/app/sign-in`):
      **PostgreSQL-backed** sliding 1-hour window on `auth_codes` (**5/hour per email**,
      **20/hour per resolved IP**) so limits hold strictly across all instances. Code issues
      and verification requests count separately, including requests for unknown accounts.
    - SSE streams (`/v1/sessions/{id}/stream`, `/app/sessions/{id}/stream`): max **5
      concurrent streams per user** (returns `429` above limit).

## 2. Static assets (`/static/*`)

Embedded in the Go binary via `go:embed` (`internal/web/static/`): `htmx.min.js`,
`htmx-ext-sse.js`, `app.css`, `app.js` (tiny progressive-enhancement helpers for
copy-to-clipboard, browser SHA-256 manual upload PUT, and nameplate camera preview).
Served with content-hash query string (`?v=<sha256-8>`) and
`Cache-Control: public, max-age=31536000, immutable`.

## 3. I1 Field Web routes (`/app/*`, all authenticated roles)

Show work dates and times in the signed-in company's time zone across the
field and office pages. Label times with the UTC offset so a repeated hour
can be distinguished. Use UTC if the zone is unavailable. Keep the original
instant in the HTML time element. Never change a visit's date because the
browser or server is in another time zone. Leave calendar dates such as the
next update day unchanged.

Built mobile-first (touch targets ≥ 48 px, body ≥ 16 px, ≥ 7:1 sunlight contrast).
HTMX requests (`HX-Request: true`) receive targeted HTML fragments; direct browser
loads receive the full shell layout. Keep job filters in the browser URL.
Disable HTMX history snapshots on workspace pages and remove previous
snapshots and paths from session storage, including on sign-in. On Back or
Forward, fetch the job list with the current session. Keep the unsent
fault in its original form outside the list, without saving a copy of
the fault or form tokens in browser storage.

Protected browser tabs recheck the cookie session on return, reconnection
and a sign-in page notification from a peer tab. Compare the page's
session-bound token with the `X-CSRF-Token` from `HEAD /v1/me`. Send no
tokens, addresses or user details between tabs. If access has ended,
remove the old page and go to sign-in. For a replacement session, go to
My jobs with that session. A transient network error or merely opening
the sign-in page must keep drafts in place.

| Method & Path | Purpose | HTMX / SSE behaviour |
|---|---|---|
| `GET /app/sign-in` | Email + 6-digit code sign-in screen (UC1) | Public; supports `?email=` (from invite) and `?next=` |
| `POST /app/sign-in/start` | Request 6-digit code | Swaps `#sign-in-form` with code-entry step |
| `POST /app/sign-in/verify` | Verify code, set `dd_session` cookie | `HX-Redirect` to safe `?next=`, otherwise `/admin` for leads and admins or `/app/jobs` for technicians |
| `POST /app/sign-out` | Revoke current cookie session, clear cookie | Redirect `303` to `/app/sign-in` |
| `GET /app/jobs` | Today's & open assigned jobs list | Filter tabs (`open`, `closed`, `cancelled`) swap `#jobs-list` |
| `POST /app/jobs` | Create new job | Redirect `303` to `/app/jobs/{id}` |
| `GET /app/jobs/{id}` | Job detail: asset card, manual chip, primary CTA | Shows Identify → Start/Resume diagnosis → Close-out |
| `GET, POST /app/jobs/{id}/follow-up` | The assigned technician can view or save an unfinished visit | Stay on the work order. Offer the same action from repair forms in a separate tab so unsubmitted repair details stay on the original page |
| `POST /app/jobs/{id}/cancel` | Cancel empty job (UC13) | Redirect `303` to `/app/jobs` |
| `GET /app/jobs/{id}/identify` | Upload/camera nameplate photo + confirm asset form (UC4) | Direct R2 PUT via `app.js` → `POST /v1/assets/identify` → pre-filled form |
| `POST /app/jobs/{id}/asset` | Confirm new asset or link existing asset | Redirect `303` to `/app/jobs/{id}` |
| `POST /app/jobs/{id}/identify/site` | Add a site while identifying an asset | Redirect `303` back to the identify form |
| `POST /app/jobs/{id}/start` | Start or resume diagnostic session (UC5) | Redirect `303` to `/app/sessions/{sid}` |
| `GET /app/jobs/{id}/close` | Close without session form (UC18) | Full page |
| `POST /app/jobs/{id}/close` | Submit fix record without session | Redirect `303` to `/app/fix-records/{fid}` |
| `GET /app/sessions/{id}` | Live diagnosis screen (history + current step card) | When `position == pending`, mounts `hx-ext="sse" sse-connect="/app/sessions/{id}/stream"` |
| `GET /app/sessions/{id}/stream` | HTML-fragment SSE stream (`progress`, `card`, `error`) | Reuses same `LISTEN` multiplexer as `/v1/sessions/{id}/stream`; sends rendered `templ` card fragment on `card` |
| `POST /app/sessions/{id}/events` | Submit reading, answer, skip, correction, feedback, note, resume | Swaps `#active-step` with skeleton + SSE mount |
| `GET, POST /app/sessions/{id}/help` | View receipts and send a question to one named lead (UC20) | Return to the same visit. Show the latest reply with the diagnosis |
| `POST /app/sessions/{id}/help/{request}/cancel` | Withdraw an open question | Return to the current receipt, including a concurrent reply |
| `POST /app/sessions/{id}/conclusion` | Accept or reject conclusion (UC7) | Accept redirects to `/app/sessions/{id}/close`; reject swaps `#active-step` |
| `POST /app/sessions/{id}/abandon` | Abandon session (UC15) | Redirect `303` to `/app/jobs/{job_id}` |
| `GET /app/sessions/{id}/close` | Close-out form pre-filled from the accepted conclusion | The technician enters any fields without a validated proposal and records parts actually used |
| `POST /app/sessions/{id}/close` | Confirm fix record (T3) | Redirect `303` to `/app/fix-records/{fid}` |
| `POST /app/fix-records/{id}` | Edit an owned, unreviewed fix during its edit window | Save the versioned edit or show the current record on conflict |
| `GET /app/fix-records/{id}` | Saved confirmation + copyable `fsm_summary` + 24 h edit button | Check the report before copying via `field.js` |
| `GET /app/assets/{id}` | Asset detail + service history newest first (UC17) | Links to prior fix records and transcripts |
| `GET /app/library` | Search manuals (UC3) | Live search form (`hx-get`, 250 ms debounce) swaps `#library-results` |
| `GET /app/library/pages/{id}` | Citation & page viewer (high-res image + text + warnings) | Pinch-zoomable page view |
| `GET /app/me` | Signed-in devices list, sign out device (UC19), sign out | `POST /app/me/sessions/{id}/revoke` swaps device row |

In diagnosis history, mark earlier results as replaced and keep all values in
order. Only the current answer or reading has a correction form. Submit its
event ID with the original sequence to reject stale forms. Show transcripts,
captions and numbered photo links through the private visit endpoint. Keep
storage keys out of the page. Office transcripts are read-only.

## 4. Back-office routes (`/admin/*`, Lead & Admin)

All `/admin/*` routes require `Lead` or `Admin`; Admin-only routes return `403` for Leads
and are omitted from navigation for Leads.

| Method & Path | Role | Purpose |
|---|---|---|
| `GET /admin` | Lead+ | Show unanswered active questions for this recipient, company follow-ups due by today in the company time zone, unreviewed repairs, open jobs and units with manual gaps. Offer setup first when there are no units. Only admins see team access, import and export tools |
| `GET /admin/help` | Lead+ | Personal inbox, oldest open requests first |
| `GET /admin/follow-ups` | Lead+ | Open work with a next customer update, earliest date first |
| `GET, POST /admin/follow-ups/{id}` | Lead+ | Check the current plan for an assigned open job, record the next action, owner and customer update date |
| `GET /admin/help/{request}` | Named recipient | Review question, unit, reported fault and read-only visit history |
| `POST /admin/help/{request}/respond` | Named recipient | Acknowledge or reply. Keep unsent text visible if the visit ended |
| `GET /admin/fixes` | Lead+ | Search by work order, technician, reviewer, site, unit or cause. Filter review state and repair outcome separately. Put unanswered questions and withheld steps first, then returns, missing check notes, other unreviewed reports and finally reviewed repairs. Order each group newest first. A check note may explain why testing was impossible. A repeat visit alone does not establish a callback. |
| `GET /admin/fixes/{id}` | Lead+ | Side-by-side fix record editor + full session transcript & citations |
| `POST /admin/fixes/{id}` | Lead+ | Save edits (`If-Match` version in hidden field); 412 renders side-by-side diff |
| `POST /admin/fixes/{id}/review` | Lead+ | Record a review, the private basis for an outcome decision, optional advice for the team and time spent. On a version conflict show the current report, its latest 50 reviews and the unsaved draft. Require a new submission. |
| `GET /admin/documents` | Lead+ | Manuals list with live ingestion progress (`hx-trigger="every 5s"` while any processing) |
| `GET /admin/documents/new` | Lead+ | Upload manual form (browser WebCrypto SHA-256 → `/v1/uploads` → direct R2 PUT → `/v1/documents`) |
| `GET /admin/documents/{id}` | Lead+ | Document detail, failed pages list, edit title/models, Retry, Delete (UC14) |
| `GET /admin/documents/{id}/status` | Lead+ | Live ingestion status fragment. Updates leave the editor fields in place |
| `POST /admin/documents/{id}` | Lead+ | Update title, kind, or linked `equipment_model_ids` |
| `POST /admin/documents/{id}/retry` | Lead+ | Retry failed pages |
| `POST /admin/documents/{id}/delete` | Lead+ | Delete document (with confirmation dialog) |
| `GET /admin/models` | Lead+ | Equipment catalogue search + add model form |
| `POST /admin/models` | Lead+ | Create manufacturer + equipment model |
| `GET /admin/jobs`, `GET /admin/jobs/{id}` | Lead+ | Team jobs link to creation, reassignment before work starts, follow-up on assigned open visits and the reopen form for closed jobs (`POST /admin/jobs/{id}/reopen`) |
| `GET /admin/assets`, `GET /admin/assets/{id}`, `POST /admin/assets/{id}` | Lead+ | Search tenant assets, inspect service history and correct versioned nameplate details. |
| `GET /admin/sites`, `POST /admin/sites/{id}` | Lead+ | Site list and edit form |
| `GET /admin/users` | Admin | User directory + invite form (`POST /admin/users`) |
| `POST /admin/users/{id}` | Admin | Change name/role or deactivate/reactivate (UC11) |
| `GET /admin/imports` | Admin | CSV import list + upload form. Keep the upload disabled until the file checker can hash the file in a secure browser context. Show how to recover if it cannot start. (`sites`/`assets`/`jobs`, mandatory dry-run preview before apply, UC12) |
| `GET /admin/imports/{id}` | Admin | Import progress/counts + Apply button (from dry run) + Download rejected CSV |
| `POST /admin/imports/{id}/apply` | Admin | Apply the accepted rows from a completed dry run. The form carries a new import ID and a session-bound CSRF token. |
| `GET /admin/exports`, `POST /admin/exports` | Admin | Request & list tenant exports (UC16) |
| `GET /admin/exports/work-orders.csv` | Admin | Download up to 50,000 jobs by opening date. For invalid dates (400) or too many rows (422), return the form with both dates and a correction when the browser accepts HTML. Keep structured errors for file clients. Never deliver partial rows. |
| `GET /admin/exports/{id}` | Admin | Export status + authenticated Download button (issues fresh 10-min presigned R2 GET) |

## 5. Error, flash and CSRF conventions for HTML routes

- Every `<head>` includes `<meta name="csrf-token" content="…">`, and `<body hx-headers='{"X-CSRF-Token": "…"}'>` automatically attaches CSRF to all HTMX mutations; plain `<form>` elements include `<input type="hidden" name="_csrf" value="…">`.
- Validation errors (`422`) re-render the form fragment with HTTP `422` (configured in HTMX via `response-targets` / `hx-on::before-swap` so `422` swaps inline), highlighting invalid fields with `aria-invalid="true"` and `aria-describedby` pointing at plain-language error messages.
- Flash notices use an `HttpOnly; SameSite=Lax` single-read cookie (`dd_flash`) cleared on render.

### Office work orders

Leads and administrators use `/admin/jobs/new` to search for a unit and enter
a reference, fault and active technician. The technician's Day queue uses the
existing job assignment. `/admin/jobs/{id}/assign` changes the technician on an
untouched open job. Submit the displayed version and replay key. A stale form
shows the latest assignment. Work already started stays with its technician.

### Unfinished visits

Close-out offers separate entries for a successful check and a reason that
service could not be verified. Preserve both on validation errors. Use only
the selected entry in the saved report. Keep any follow-up measurement and
private notes when editing the verification.

Both workspaces check job access and the permitted owners on the server.
Require the current job version, a retry key and a CSRF token on save.
If the update date is invalid or another user changed the job, recheck
access. Show the rejected entries separately from the current saved plan.
The customer preview and copy action use only the saved plan with an active
owner. Saving a plan never submits a repair or closes the order.

On both technician and lead report pages, check the report ID, job,
unit, version and current service summary on each copy. If the report
changed, withhold both the old customer update and service notes. Open
the latest record in a separate tab so unsaved review notes survive.
Failed or interrupted checks leave the clipboard unchanged. If the server
refuses access or reports the record missing, remove the report and its
forms from the page. Apply the same rule to a follow-up, including its
owner list and editable fields. A temporary error or a changed plan
keeps the user's unsaved entries.

### Company setup

`/admin/setup` shows leads and administrators counts of active technicians and
leads, ready and partial manuals, units, and assigned active visits. Only
administrators get invitation and import links. These counts do not verify
email delivery, manual relevance, phone sync or offline access. Ask the
technician to check one real reference offline before dispatch.

Each company has one contact for missing manuals. Show that name on the
office dashboard beside manual gaps and in company setup. Administrators
can choose an active lead or administrator in their company with
`POST /admin/setup/manual-owner` (CSRF token, user ID and version).
Record each change in the audit log. A replay of that change succeeds.
On a competing edit, show the current owner and require a fresh choice.
No message is sent.

Until a choice is made, use the earliest active administrator, then the
earliest active lead, or no contact if neither exists. Use this fallback
while the saved owner is inactive or ineligible. Keep the saved preference
until the administrator changes it.

Show 25 units at a time. The missing or partial view includes units with no
ready manual or with any partially processed manual. Show all visible matching
families in import precedence order. A lead can link one to a previously
imported unit with `POST /admin/setup/{id}/link`. Check the current company,
matching model, asset version and replay key. Never bulk-change existing units.

For each linked unit, open the family's manuals with
`/admin/documents?equipment_model_id=…`. Preserve the family when refreshing
progress or turning the page. Show each manual's kind, status and page counts.
If two ready or partially ready manuals cover the same kind, ask the lead to
compare their revisions. This is a prompt for review. It does not establish
that their instructions disagree or that the newest upload applies.

On `/admin/models` enter a literal model prefix and a full example from a
nameplate. Check the example against the prefix and list existing matches in
import order. Multiple families can match. Confirm the correct family on the
unit before using a manual. Save the prefix as an escaped, anchored pattern.
After adding or reusing a family, open the manual upload page with the
returned family selected. Resolve the ID within the signed-in company's
catalogue. Let the lead remove that selection, search for additional covered
models, check existing manuals or go straight to unit coverage without a PDF.

After importing sites, offer equipment import. After importing equipment,
offer unit coverage and work orders. The next link selects the correct CSV
kind. After an error the correction link keeps the current file type.
Each file still requires its own preview and explicit application. Show
the counts together and flag missing serials separately from rejected rows
before applying. Keep the warning visible on a small phone.
