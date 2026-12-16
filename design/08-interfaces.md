# 08 Interfaces

## API conventions (`/v1`)

- JSON, `snake_case`, UTF-8; timestamps RFC 3339 UTC; IDs are UUID strings.
- Auth: `Authorization: Bearer <token>` (mobile) or session cookie (web, with CSRF token).
- For bearer sessions, `GET /v1/me` includes the current `expires_at` after applying
  the server's sliding and absolute limits. The phone uses this time for offline
  access. No token or device proof is returned by this endpoint.
- Every request carries `X-Request-ID` (generated if absent, echoed, logged).
- Non-entity state-changing actions (`cancel`, `reopen`, `close`, `review`, `retry`,
  `PATCH` edits) accept `Idempotency-Key: <uuidv7>` (stored 30 days) so retries after
  a lost response return the original result instead of failing with `412`. Mobile
  always sends `Idempotency-Key`.
- Pagination: list endpoints use opaque base64url keyset cursors (`cursor`, `limit`
  1–100 default 50) over a deterministic sort order (newest first by UUIDv7 `id`, or
  explicit priority order for Jobs); `next_cursor: null` marks the end.
- `GET /v1/assets?manufacturer=…&serial=…` narrows a unit list to a nameplate
  match in the caller’s company. Supply both values together, each 1–100
  characters. Trim surrounding whitespace. Ignore case for the manufacturer
  and require the exact serial. The other filters and cursor still apply.
- A unit includes its site name, optional street address and site version.
  `site_version` changes when a site is edited independently of the unit.
  `GET /v1/assets?q=…` matches site names and addresses as well as the
  manufacturer, model and serial.
- The unit, job and equipment catalogue searches accept a literal substring
  of the displayed make and model (manufacturer and family for catalogue
  entries). Join the two names with a space. Ignore case and surrounding
  query whitespace. Allow 201 characters for two 100-character names and
  the space. Keep the separate nameplate match exact as described above.
- Each history entry in `GET /v1/assets/{id}` tells the viewer whether the
  job is accessible (`can_open_job`). Include `fix_record_id` for a readable
  report, including one the viewer confirmed before reassignment. Include
  `session_id` only with job access. Include `job_version` only with job
  access. Use it to compare a downloaded entry with the same job from a
  later workday or detail read. A change to the job does not change the
  equipment version. Each destination checks access again.
- Leads and administrators may set an immutable `external_ref` on `POST /v1/jobs`.
  Trim it to 1–100 characters. Each company can use a reference once across
  office jobs and CSV imports. A duplicate returns 409. Change the assignee only
  on an open job without a session or a fix, with the current job version.
- `GET /v1/jobs?q=…` searches the caller's accessible visits by site name, address,
  work order, assigned technician, reported fault, manufacturer, model or serial. Match a literal
  case-insensitive substring up to 201 characters. Apply assignment, asset and
  status filters before the existing cursor. Blank queries list all matches.
- `GET /v1/jobs?view=day` puts work in progress first, then open jobs,
  then past visits. Order each group by descending opening time for current
  work or completion time for past visits, then descending job ID. Apply
  the same permission checks and filters before paging. A cursor can only
  continue a page from the same view. Omit the view for the default order.
- `GET /v1/jobs?view=history` lists only closed and cancelled jobs in that
  same scope. Sort by completion time, newest first, then descending job ID.
  Fall back to the opening time for a missing completion date. Keep the
  history cursor separate from the default list. Reject an unknown view or
  an open or in-progress status with this view.
- `GET /v1/jobs?include=details` adds a `details` object to each job on
  the same scoped page. It includes the unit, current or latest session
  header and confirmed report IDs, newest first, as in `GET /v1/jobs/{id}`.
  For assigned jobs include `assignee` with the same ID as `assigned_to`,
  name and active status. Omit email and other account fields.
  When present, `ended_diagnoses` lists confirmed abandoned visits on that
  job, newest end first. Include only the session and job IDs, end time,
  reason code and an optional `safety_reported` flag for visits where a technician
  reported a risk. Keep the actual report and the original equipment in the
  log. Read it through the authorized session endpoint. Starting
  another visit or closing the job keeps earlier logs reachable. Read the
  job, current diagnosis and earlier visits from one consistent snapshot.
  Apply assignment and tenant checks before looking up related records.
  Without this parameter the endpoint returns the compact list as before.
- Mobile sends `X-App-Version`. Below the minimum supported version the server returns
  **426** with an upgrade message.
- Validation: request bodies are decoded strictly (unknown fields rejected), then
  validated; all field errors are returned together.
- Errors use RFC 9457 problem details:

```json
{ "type": "/errors/validation", "title": "Invalid input", "status": 422,
  "code": "validation", "errors": [{ "field": "reading.unit", "message": "must be a voltage unit" }],
  "request_id": "…" }
```

| Status | `code` | Meaning |
|---|---|---|
| 400 | `bad_request` | Malformed JSON or parameters |
| 401 | `unauthenticated`, `invalid_code` | Missing/expired token, or invalid/expired sign-in code |
| 403 | `forbidden` | Role not allowed |
| 404 | `not_found` | Missing, or in another tenant (never revealed) |
| 404 | `upload_not_found` | One `/v1/sync` item could not link an upload. A missing, purged, wrong-kind or unowned slot gives the same reply. Return no key. This refusal permits replacing the missing upload on retry. |
| 409 | `conflict`, `invalid_transition`, `idempotency_mismatch` | State does not allow it |
| 412 | `version_mismatch` | `If-Match` failed |
| 413 | `too_large` | Upload limits |
| 422 | `validation` | Field errors |
| 424 | `dependency_failed` | In `/v1/sync`, skipped because an earlier write for the same `resource_id` failed during replay |
| 426 | `upgrade_required` | App too old |
| 429 | `rate_limited` | With `Retry-After` |
| 503 | `degraded` | A dependency is down; body says which features still work |
| 503 | `storage_pressure` | New uploads, manuals and CSV imports pause when measured database volume usage reaches 90%. `Retry-After` gives the retry interval in seconds. |

**Versioning:** only additive changes within `/v1` (new fields, new endpoints, new
enum values that clients must tolerate as "unknown"). Breaking changes mean `/v2`,
with `/v1` kept for at least 90 days and the app's minimum version raised.

## Endpoints

**The complete contract is [openapi.yaml](openapi.yaml)** (OpenAPI 3.1, linted in CI):
every path, parameter, request and response body, status code and schema, including
the step card, event payloads and SSE message shapes. Server handlers and the mobile
client's types are generated from or tested against it.

| Area | Paths |
|---|---|
| Health | `/healthz`, `/readyz` |
| Auth | `/v1/auth/email/start`, `/v1/auth/email/verify`, `/v1/auth/sign-out`, `/v1/auth/sessions[/{id}]`, `/v1/me` |
| Users (admin) | `/v1/users[/{id}]` |
| Sites, assets, catalogue | `/v1/sites[/{id}]`, `/v1/assets[/{id}]`, `/v1/assets/identify`, `/v1/assets/{id}/nameplate`, `/v1/equipment-models` |
| Jobs | `/v1/jobs[/{id}]`, `/v1/jobs/{id}/cancel`, `/v1/jobs/{id}/reopen`, `/v1/jobs/{id}/close`, `/v1/jobs/{id}/follow-up` |
| Sessions | `/v1/sessions[/{id}]`, `/v1/sessions/{id}/events`, `…/stream`, `…/conclusion`, `…/abandon`, `…/close`, `…/fix-draft` |
| Lead questions | `/v1/sessions/{id}/help`, `…/help/{request}/cancel`, `/v1/help[/{request}]`, `/v1/help/{request}/respond` |
| Fix records | `/v1/fix-records[/{id}]`, `/v1/fix-records/{id}/review` |
| Library and documents | `/v1/library/contact`, `/v1/library/search`, `/v1/library/pages/{id}`, `/v1/library/prefetch`, `/v1/documents[/{id}]`, `/v1/documents/{id}/retry` |
| Files and data | `/v1/uploads`, `/v1/imports[/{id}]`, `/v1/exports[/{id}]`, `/v1/sync` |

`GET /v1/jobs/{id}/follow-up` returns the assigned open job, current plan
(if any) and eligible active owners. A technician may name themselves or
an active lead or admin. Leads and admins can choose any active teammate.
`POST` requires the job version in `If-Match` and a UUIDv7 `Idempotency-Key`.
The visit result, customer-safe work summary, next action, owner and update
date are required. The date cannot precede today in company time. Saving
increments the job version without changing its status. Closing or cancelling
retires the plan. Reopening does not revive it.

Once a planned visit has a unit, a job edit or nameplate scan cannot move
that plan to another unit. A visit without a unit can still receive its
first one. A lead can transfer an open visit before the first session or
repair. Transferring the visit does not change who owes the customer an
update.

The office lists active plans by update date at `/admin/follow-ups`.
Leads and admins can revise a plan at `/admin/follow-ups/{id}`. On each
read, `overdue` is true if the date has passed in company time. Keep the
date and owner visible for the team. Withhold the customer preview and copy
action until an active owner and a current date are on file. A date due
today remains valid through the company day. The customer preview uses
only the saved visit result, summary, next step and date, or the confirmed
work action for a completed visit. Copy is explicit and never sends a
message. For an open visit, check access, job version, active owner and
date again on Copy. If the plan changed or a temporary error prevents
verification, leave the clipboard and any form edits intact. Offer a way
to review the saved plan before a new copy attempt. On a browser refusal
(401, 403, 404 or 410), clear the plan and form without copying.

When entering or editing a repair on the web or phone, identify which
text the customer may read. Link the work field to a visible hint that
points to the internal notes. Mark notes as team information. Include
the notes in the office copy and keep them out of the customer text.

For a completed visit, read the report again on Copy. On each read,
`current_for_job` is true only for the latest report on a closed job
with the same unit. A reopening can change this flag without changing
the report version. A saved receipt reflects the original response.
Do not use an old receipt to confirm that the job is still closed.
Show earlier reports as history. Keep their internal notes available
and withhold the customer update. A changed report or lost access
must leave the clipboard untouched.

Use **Copy office notes** for the full service record and **Copy customer
update** for the shorter message. Show only the confirmation for the
latest action. Keep both actions unavailable until the check and the
clipboard write finish. If either action fails, never substitute the
other text.

If the phone receives a `429` with `Retry-After` of at most one second
during either Copy check, retry only that read. Wait one second before
the first retry and two before the last. Keep the original account,
request deadline and cancellation signal. Require a fresh match before
writing to the clipboard.

When closing a job without diagnosis, a phone sends `expected_asset_id`
and `expected_fix_count`. Count the confirmed reports on that job, including
zero. After recognizing retries, check the count under the job lock. If the
unit or count has changed, return `409 conflict` for the write or that item
in a sync batch. This protects a job that was closed and reopened on the
same unit. For an additional confirmed repair, return `RepairConflict` in
`current` only to an actor still allowed to close this job. Include the job
and unit IDs, job status, latest confirmation time, cause and action.
Older requests retain their original replay identity.

A phone correcting a result sends the ID of the effective reading, answer or
correction in `expected_result_id`. This is in addition to `corrects_seq` or
`corrects_event_id`, which identifies the original result. The server checks
the expectation under the session lock after recognizing exact retries.
A changed result returns `409 invalid_transition` on direct writes and the
corresponding item failure in a sync batch. Older clients may omit this field.

The assigned technician reads the visit's help history and active recipients
at `GET /v1/sessions/{id}/help`. Sending a question uses a client UUID,
one recipient and the question. The server returns 201 once and 200 for
the same request. Changed payloads and competing open requests return 409.
Only the sender may cancel. No diagnostic event or external notification
is produced. Only the named active lead or administrator can open the
inbox item, acknowledge or reply. Acknowledgments and identical replies
are safe to retry. Answered, cancelled and ended visits leave the inbox.
Status and receipts are server-confirmed. See UC20.

For an abandoned diagnosis, `GET /v1/sessions/{id}` can return
`equipment_at_start`. After checking session read access, return only the
unit ID, make, model and available serial captured when the diagnosis
started. A corrected job can point at another unit. Omit this field for
older sessions with no original label, even if a later generation captured
equipment details. Keep the rest of the model input private.

`POST /v1/sessions/{id}/abandon` and its sync result keep the session fields
at the top level. Include the same original unit when available and the
confirmed `abandoned` event in `event`, including on an exact retry.
The phone can now save the reason without fetching the whole transcript.

`GET /v1/sessions/{id}/events/{event}/photos/{number}` returns an oriented
JPEG or PNG with camera metadata removed. Number photos from 1, in the
order of the symptom photos. A separate photo event has just photo 1.
Check session read access, event membership, original uploader and stored
digest before serving the image. Return 404 for an absent photo and 429
with a retry interval if both image processing slots are busy. Use
`Cache-Control: private, no-store`.

`GET /v1/assets/{id}/nameplate` serves the confirmed equipment label under
the same image and cache limits. Require permission to read the unit.
Resolve the referenced upload in the caller's company. A missing unit or
label returns 404. Never accept an object key from the viewer.

`GET /v1/library/contact` returns only the name and role of the active
company contact for missing manuals (see [company setup](16-web.md#company-setup)).
All signed-in team members can read it. Return an empty object when no one
is available. Never include email, user ID or setting version.

`GET /v1/library/search` accepts one to 300 characters. Look up the complete
identifier first. A single code such as E33.2 must never be split into
an exact match for E33. For a symptom, also find codes in its text.

With `equipment_model_id`, `GET /v1/library/search` returns only documents
linked to that model, including in code and part results. Include the
requested ID in the response even for an empty list. A search without a
model covers the caller's library and omits the ID. The separate diagnosis
retrieval rules in [brain.md](brain.md#2-retrieval-librarysearch) still apply.

For a single asset, `GET /v1/library/prefetch` returns the visible unit's
`equipment_model_id` with the pages, fault codes and parts for that model.
Use the same part number, description and page reference as online search.
Only include references to pages in this response. Hold the model stable
during the read. An invisible or unmatched unit returns an empty
bundle without a model ID. Multi-unit requests retain the combined response.

Back office and I1 pages are HTML under `/admin` and `/app`, built on the same `app`
services, so they share the API's validation and authorization (full route map,
middleware order, CSP, rate limiting, and HTMX/SSE contracts in [16-web.md](16-web.md);
CSV import, export archive, and email templates in [15-jobs.md](15-jobs.md)).

## SSE events (`/v1/sessions/{id}/stream`)

| Event | Data |
|---|---|
| `progress` | `{stage: "waiting" | "looking_up_fault_code" | "searching_manual" | "reading_pages" | "checking_prior_fixes" | "checking_asset_history" | "writing", detail}` |
| `card` | The full `StoredStepCard` (brain.md §3) |
| `superseded` | `{for_seq}`: a newer answer replaced this generation |
| `error` | `{code: "brain_unavailable" | "budget_exceeded" | "invalid_card" | "internal", message, retryable}` |
| `heartbeat` | every 15 s |

Every event has an `id` (the event `seq`, or a progress cursor) for resumption.

**Stream ordering and `NOTIFY` safety:** when a client connects (or reconnects with
`Last-Event-ID`), the handler executes `LISTEN session_<id>` **before** querying
`session_events WHERE seq > last_event_id`, replays any missed `step_card` or `error`
events, and deduplicates by `seq` while forwarding live notifications. PostgreSQL
`NOTIFY` carries only a thin envelope (never the full card JSON, avoiding Postgres's
8 KB `NOTIFY` payload limit); for `card` and `error` notices, the stream handler
loads the full row from `session_events` by `seq`.

## Timeouts: what each side may safely do

| Call | Timeout | After a timeout the caller may |
|---|---|---|
| Any mobile mutation | 15 s | Retry with the same ID indefinitely (idempotent) |
| `POST /events` | 15 s | Retry same ID; then open the stream to get the card |
| Stream | Heartbeat gap > 45 s | Reconnect with `Last-Event-ID` |
| Upload PUT | 120 s | Request a new URL and re-upload with the same key |
| Server → Claude diagnosis | 30 s without stream progress per attempt, within the 120 s generation window | Up to two transient retries across a generation, each with a separate model budget reservation |
| Server or worker → Voyage | 500 ms total for an interactive query. 10 s total for a document | Up to 3 retries within the overall window. Query failures fall back to text search |
| Server → Deepgram | 30 s total per submission, independent of the mobile request | Up to 2 transient retries within this window. The technician can replay the same audio event or type. |
| Worker → email provider | 12 s | River retries explicit throttles. Unknown submissions follow the provider-specific handling in [15 §Transactional email](15-jobs.md#6-transactional-email-contract-internalprovidersemail). |
| Server → object store | 30 s | Retry (PUT by key is idempotent) |
| Offline sync verification of an owned photo or audio upload | 120 s across the metadata lookup, download and validation | The caller can retry after its 15 s deadline. The server stores the accepted digest before committing a reference. |

Voyage and Deepgram use exponential backoff for transient transport errors and HTTP
408, 429, 500, 502, 503 and 504. They honor a valid `Retry-After` within the
overall deadline and return the provider status when a retry cannot fit.
The provider caller's cancellation or an earlier deadline takes precedence. Redirects stop
at the original response. A retry may repeat paid work at the provider.

Before a session starts, `POST /v1/jobs/{id}/symptom-transcript` previews
the assigned technician’s verified audio for the selected unit. It shares
the two transcription slots with saved answers. For this draft, cancel work
on disconnect or after 14 seconds. Reject concurrent previews of the same
clip. An explicit retry may repeat provider work. Only `POST /v1/sessions`
with the reviewed symptom, `source: voice` and `audio_key` attaches the clip.
If speech is unavailable, return 503 and keep typed entry available.

For a step answer or a voice note, the server records the audio event before
requesting a transcript. In every sync request, finish the writes before
transcribing recordings. Once the clip is accepted, a transcription outage
must not block a later note, answer or request to end the visit. A failed
recording write still blocks dependent changes.
The direct event endpoint and sync allow 14 seconds for this work in the mobile
request. A retryable 503 can arrive while the server continues transcribing.
Retry with the original event ID to receive the same stored event. When the
transcript answers the current card, the server schedules the next card even
if the technician has disconnected.

Each server admits two transcriptions at a time. It reads the authorized audio
before acquiring a 60-second database claim for the provider call and commit.
A replacement server can acquire an expired claim. A process killed after
submission can leave the provider's billing outcome unknown. PostgreSQL admits
one transcript per audio event.

The Claude watchdog starts before opening the request. Content blocks, model
content deltas (including thinking and tool arguments) and a terminal message
delta count as progress. Pings do not extend the deadline. A stream ends at
`message_stop`. Final usage requires confirmed input and output token counts.
The SDK performs one attempt and stops at redirects. The engine waits 250 ms
before the first retry and 500 ms before the second, or longer if a valid
`Retry-After` fits within the remaining caller window. Eligible failures
include interrupted or stalled streams, transient network errors, HTTP 408,
429, 500, 502, 503, 504 and 529, and transient streamed provider errors. A
provider refusal, a definitive error or caller cancellation stops automatic
retries. Unconfirmed usage keeps that attempt's full reservation. Confirmed
usage settles only that attempt, including when Claude refuses. A denied
retry admission publishes `budget_exceeded`. An exhausted transport attempt
publishes `brain_unavailable` while the generation context remains active.

The interactive embedding deadline is provisional. It gives Voyage up to
500 ms of the 800 ms search target and leaves 300 ms for the application and
PostgreSQL. Text-only fallback uses the original search context. Measure live
embedding latency, fallback frequency and retrieval accuracy on staging
before using the budget as a production performance claim.

## Files

| File | Limits | Validation |
|---|---|---|
| Manual PDF | ≤ 200 MB, ≤ 2,000 pages | Client supplies `sha256` on `POST /v1/uploads`. The presigned PUT signs the digest as `x-amz-checksum-sha256` on compatible S3 endpoints or `x-amz-meta-sha256` on R2. The API verifies the actual digest before registration. The worker checks PDF magic bytes, page count and encryption |
| Photo | JPEG/HEIC/PNG ≤ 15 MB | Magic bytes; EXIF location stripped on ingest |
| Audio | AAC/M4A/WAV ≤ 2 minutes | Magic bytes; duration |
| CSV import | UTF-8, header row, ≤ 50,000 rows | Per-row validation with an error report |

For photos and audio, the client may supply `sha256` on `POST /v1/uploads`.
After successful validation, the server records the SHA-256 of the original
uploaded bytes, including when the client omits it. Each later verification must
match the recorded digest.

CSV formats (R1):

```
sites.csv:  external_ref,name,address
assets.csv: external_ref,site_external_ref,manufacturer,model,serial,refrigerant,installed_on
jobs.csv:   external_ref,asset_external_ref,opened_at,closed_at,reported_fault,resolution_notes,assigned_email
```

For an open work order leave `closed_at` and `resolution_notes` empty. Supply
the fault and the email of an active company member. Closed history can omit
`assigned_email`. Import sites first, then assets, then work orders. Keep the
same reference for each record on later runs. See [import rules](15-jobs.md#4-csv-import-specification-uc12-run_import).

Administrators can download header-only templates under
`/admin/imports/templates/{sites|assets|jobs}`. After applying the preview,
`GET /admin/exports/work-orders.csv` reconciles each work order by external
reference and DuctDelta job ID. Optional `from` and `through` dates apply to the
opening date in company time, inclusive. Downloads are private and audited.
For both work order and service history comparison CSVs, write timestamps
in the company's time zone with the RFC 3339 offset at that instant. This
keeps dates aligned with the filter and distinguishes repeated hours during
clock changes. Keep UTC for historical offsets that include seconds and
cannot be represented exactly. Leave missing times blank.
There is one row per job, including jobs without a diagnosis or linked unit.
Current follow-ups include visit_result, visit_summary, next_action,
follow_up_owner and customer_update_by. The archive also retains prior entries.
The latest confirmed repair appears only on a closed job. Previous reports
remain in the archive. The CSV separates imported notes from actual work, parts
(JSON quantities and descriptions), technician notes, confirmation and outcome.
The final `service_result` column records restored or unverified at that
visit. It stays blank for older or reopened orders without a current result
and for a restoration claim missing [valid evidence](07-rules.md).
The office and technician use the same confirmed work and visit result for
the customer preview. Do not include private notes or a long-term verdict.
It is an office report with internal notes, not a customer handout or upload
template. CSVs over 50,000 jobs require a shorter date range. No dispatch
provider connection is required.

### Service history comparison CSV

Use the company's visit export independently of the active work-order import.
One row per visit, including work outside DuctDelta. Include ineligible calls
and later visits as evidence. The order and unit references use the company's
stable identifiers. The file has at most 5,000 rows and 900 KiB.

```csv
visit_ref,external_ref,asset_external_ref,opened_at,closed_at,family,difficulty,eligible,return_of,relation
V1,W1,U1,2026-01-02T08:00:00Z,2026-01-02T09:00:00Z,Fan,routine,yes,,unknown
V2,W1,U1,2026-01-04T11:00:00Z,,Fan,complex,no,V1,same_fault
```

Give each visit a unique reference even when the work order stays the same.
Use timestamps with offsets. Leave the close time blank for an open visit.
Mark eligibility yes or no using the partner's agreed scope. Use routine,
complex or unknown difficulty. A planned, unrelated or same_fault return
must reference an earlier closed visit on the same unit. Use unknown for
initial or unresolved visits. Paperwork is never eligible. Missing order
and unit references stay visible. Reject the entire comparison on a row or
link error so a missing return cannot improve results.

The comparison reads a consistent company snapshot. Admins can reconcile
visit times against work orders, guidance sessions, named requests, review
minutes and recorded per-session charges. Mark abandoned sessions and
unsettled reservations separately. Count each charge once, including retries.
Do not include private review text, questions, transcripts or customer details.
Treat costs as the recorded subset. Exclude manual preparation, unlinked calls,
storage and other overhead from that subtotal.

The comparison download contains visit, reopening, unmatched_order,
unassigned_session and unassigned_report rows. Count only visit rows marked
in_scope for the cohort. Keep supporting rows for investigation. Include
file identity, expected and observed counts, time zone, observation cutoff
and generation time. Show only recorded costs and distinguish unknown
review minutes from zero. Time from starting a session to accepting a
conclusion measures app activity. It cannot establish arrival time or savings.

Comparison requires an admin. It records the operator, time, range, coverage
declaration, expected and actual counts and SHA-256 of the file in the audit.
Do not store the comparison file or change any order, repair or outcome.
In Data exports, open Compare service visits (`GET /admin/visits`) and
download the template (`GET /admin/visits/template.csv`). The protected
multipart form posts to the same page. Validate the file before showing
counts. Return line-specific errors and keep the date and count inputs.
The private download uses the exact snapshot shown on screen.

## External integrations

| Service | We send | We get | Contract notes |
|---|---|---|---|
| Claude (`claude-opus-5-5`, `claude-haiku-5-5`) | System prompt, session messages, page text and images, photos | Streamed content, tool calls, structured step cards | Official Go SDK; server-side refusal fallbacks on; adaptive thinking; costs logged in `llm_calls` |
| Voyage | Page text, query text | 1024-dim vectors | Model version pinned; changing it means re-embedding (a River backfill) |
| Deepgram | Audio clip, keyword list (manufacturer and part terms) | Transcript with confidence | Pre-recorded API. Every request sets `mip_opt_out=true` and `redact_usage=true` |
| Email provider | Sign-in codes, invites | Delivery status | Templates in repo |
| FSM (later) | Fix-record summaries | Jobs, assets, history | Adapter per platform behind one interface |

Deepgram's per-request model improvement opt-out controls retention of audio
and transcripts. The usage redaction flag independently suppresses sensitive
query parameter values in usage logs. Confirm commercial data-use,
retention, processing region and billing terms for the selected provider
accounts before the pilot. [Deepgram data handling](https://developers.deepgram.com/trust-security/your-data) · [Deepgram usage redaction](https://developers.deepgram.com/docs/redact-usage)
