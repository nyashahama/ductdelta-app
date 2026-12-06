# 08 Interfaces

## API conventions (`/v1`)

- JSON, `snake_case`, UTF-8; timestamps RFC 3339 UTC; IDs are UUID strings.
- Auth: `Authorization: Bearer <token>` (mobile) or session cookie (web, with CSRF token).
- Every request carries `X-Request-ID` (generated if absent, echoed, logged).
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
| 401 | `unauthenticated` | Missing or expired token |
| 403 | `forbidden` | Role not allowed |
| 404 | `not_found` | Missing, or in another tenant (never revealed) |
| 409 | `conflict`, `invalid_transition`, `idempotency_mismatch` | State does not allow it |
| 412 | `version_mismatch` | `If-Match` failed |
| 413 | `too_large` | Upload limits |
| 422 | `validation` | Field errors |
| 426 | `upgrade_required` | App too old |
| 429 | `rate_limited` | With `Retry-After` |
| 503 | `degraded` | A dependency is down; body says which features still work |

**Versioning:** only additive changes within `/v1` (new fields, new endpoints, new
enum values that clients must tolerate as "unknown"). Breaking changes mean `/v2`,
with `/v1` kept for at least 90 days and the app's minimum version raised.

## Endpoints

```
POST /v1/auth/email/start      {email}                         → 202 (always)
POST /v1/auth/email/verify     {email, code}                   → {token, user}
POST /v1/auth/sign-out                                         → 204
GET  /v1/me                                                    → {user, tenant}

GET  /v1/jobs?assigned=me&status=open                          → {items, next_cursor}
POST /v1/jobs                  {id, asset_id?, reported_fault, assigned_to?}   → job
GET  /v1/jobs/{id}                                             → job + asset + session summary

POST /v1/assets/identify       {photo_key, site_id?}           → {fields{…, confidence}, equipment_model?, existing_asset?}
POST /v1/assets                {id, site_id, manufacturer_text, model_text, serial, …}  → asset
GET  /v1/assets/{id}                                           → asset + history
PATCH /v1/assets/{id}          If-Match                        → asset

POST /v1/sessions              {id, job_id, symptom, photo_keys[]}             → session (+ pending)
POST /v1/sessions/{id}/events  {id, kind, payload, client_created_at}         → {event, position: card|pending}
GET  /v1/sessions/{id}                                         → session + events
GET  /v1/sessions/{id}/stream  (SSE, Last-Event-ID)            → events below
POST /v1/sessions/{id}/close   {idempotency_key, fix_record{…}}               → fix_record

GET  /v1/fix-records/{id}                                      → fix_record
PATCH /v1/fix-records/{id}     If-Match                        → fix_record
POST /v1/fix-records/{id}/review  {outcome_override?}          → fix_record (lead)

GET  /v1/library/search?q=&equipment_model_id=&kind=           → {hits}
GET  /v1/library/pages/{id}                                    → {text, image_url, warnings}
GET  /v1/library/prefetch?asset_ids=…                          → pages + fault codes for offline cache
POST /v1/uploads               {kind, content_type, bytes}     → {key, put_url, expires_at}
POST /v1/documents             {id, key, title, kind, equipment_model_ids[]}   → document (lead)

POST /v1/sync                  {mutations: [{id, method, path, body}]}         → per-item results
```

Back office and I1 pages are HTML under `/admin` and `/app`, using the same services.

## SSE events (`/v1/sessions/{id}/stream`)

| Event | Data |
|---|---|
| `progress` | `{stage: "looking_up_fault_code" | "reading_pages" | "checking_prior_fixes" | "writing", detail}` |
| `card` | The full step card (brain.md §3) |
| `superseded` | `{for_seq}`: a newer answer replaced this generation |
| `error` | `{code, message, retryable}` |
| `heartbeat` | every 15 s |

Every event has an `id` (the event seq or a progress counter) for resumption.

## Timeouts: what each side may safely do

| Call | Timeout | After a timeout the caller may |
|---|---|---|
| Any mobile mutation | 15 s | Retry with the same ID indefinitely (idempotent) |
| `POST /events` | 15 s | Retry same ID; then open the stream to get the card |
| Stream | Heartbeat gap > 45 s | Reconnect with `Last-Event-ID` |
| Upload PUT | 120 s | Request a new URL and re-upload with the same key |
| Server → Claude | 30 s with no tokens while streaming; 120 s total per call | SDK retries twice (safe: no side effects); then `error` event, retryable |
| Server → Voyage | 10 s | Retry 3× with backoff (safe) |
| Server → Deepgram | 30 s | Retry 2× (safe); then ask the tech to type |
| Server → email provider | 10 s | Retry 3× via River with the provider's idempotency key |
| Server → object store | 30 s | Retry (PUT by key is idempotent) |

## Files

| File | Limits | Validation |
|---|---|---|
| Manual PDF | ≤ 200 MB, ≤ 2,000 pages | Magic bytes; opens in PDFium; not encrypted |
| Photo | JPEG/HEIC/PNG ≤ 15 MB | Magic bytes; EXIF location stripped on ingest |
| Audio | AAC/M4A/WAV ≤ 2 minutes | Magic bytes; duration |
| CSV import | UTF-8, header row, ≤ 50,000 rows | Per-row validation with an error report |

CSV formats (R1):

```
sites.csv:  external_ref,name,address
assets.csv: external_ref,site_external_ref,manufacturer,model,serial,refrigerant,installed_on
jobs.csv:   external_ref,asset_external_ref,opened_at,closed_at,reported_fault,resolution_notes
```

## External integrations

| Service | We send | We get | Contract notes |
|---|---|---|---|
| Claude (`claude-opus-5-5`, `claude-haiku-5-5`) | System prompt, session messages, page text and images, photos | Streamed content, tool calls, structured step cards | Official Go SDK; server-side refusal fallbacks on; adaptive thinking; costs logged in `llm_calls` |
| Voyage | Page text, query text | 1024-dim vectors | Model version pinned; changing it means re-embedding (a River backfill) |
| Deepgram | Audio clip, keyword list (manufacturer and part terms) | Transcript with confidence | Pre-recorded API |
| Email provider | Sign-in codes, invites | Delivery status | Templates in repo |
| FSM (later) | Fix-record summaries | Jobs, assets, history | Adapter per platform behind one interface |
