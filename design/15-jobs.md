# 15 Background jobs, data pipelines and email (`internal/jobs`)

All asynchronous and scheduled work runs on **River** inside PostgreSQL 18 (`cmd/worker`).
Handlers enqueue River jobs inside the **same database transaction** as the domain write
(`riverClient.InsertTx`) so work is never lost or orphaned.

## 1. River queues and worker concurrency

The table gives the fleet totals. The pilot runs one worker. At the design point,
set `WORKER_PROFILE=design-point` on both worker instances. Each admits up to
20 urgent, 8 ingest, 10 embed, 4 data and 2 maintenance jobs at once.

| Queue | Concurrency (pilot) | Concurrency (design point) | Purpose |
|---|---|---|---|
| `urgent` | 10 | 40 | Transactional emails (`send_email`), expired step recovery (`sweep_pending_steps`) |
| `ingest` | 4 | 16 | PDF parsing, PDFium rendering, Haiku page extraction (`ingest_document`, `process_page`, `finish_document`) |
| `embed` | 4 | 20 | Voyage embedding (`embed_page`) — isolated so Voyage outages pause embeddings without stalling PDF rendering or emails |
| `data` | 2 | 8 | CSV imports (`run_import`), tenant exports (`run_export`), R2 blob deletions (`delete_document_objects`) |
| `maintenance` | 2 | 4 | Periodic retention sweeps, idle session abandonment, outcome labelling |

## 2. Authoritative River job catalog

Every job sets `app.tenant_id` inside each DB transaction before touching tenant rows
(except cross-tenant sweeps, which iterate active tenants or call privileged retention
functions).

### On-demand jobs

| `Kind` | Queue | Args JSON | Unique key | Max attempts | Timeout | Idempotency contract |
|---|---|---|---|---|---|---|
| `send_email` | `urgent` | `{idempotency_key, template, to, vars}` | `idempotency_key` (24 h) | 5 | 15 s | Uses Resend idempotency when available and fences ambiguous Postmark/SES sends in PostgreSQL |
| `ingest_document` | `ingest` | `{tenant_id, document_id}` | `(tenant_id, document_id, generation)` while queued/running | 3 | 5 m | Validates PDF, reserves tenant page capacity, sets `documents.status = 'processing'`, inserts `pages` with `ON CONFLICT (document_id, number) DO NOTHING`, enqueues `process_page` per pending page |
| `process_page` | `ingest` | `{tenant_id, document_id, page_id, page_number}` | `page_id` while queued/running | 5 | 2 m | Renders PNG to deterministic key `t/{tid}/pages/{doc}/{n}.png` (overwrite idempotent), transcribes if text < 200 chars, classifies, extracts, writes T5; enqueues `embed_page` + `finish_document`. On 5th attempt failure, marks `pages.status = 'failed'`, `last_error`, and enqueues `finish_document` |
| `embed_page` | `embed` | `{tenant_id, page_id}` | `page_id` while queued/running | 8 | 30 s | Reads `pages.text`; calls Voyage (`voyage-3-large`); updates `pages.embedding`; no-op if `page` deleted or already embedded with same text hash |
| `finish_document` | `ingest` | `{tenant_id, document_id}` | `document_id` (unique across `available`/`scheduled`, 5 s snooze) | 5 | 30 s | Locks `documents` row; if `EXISTS (pages WHERE document_id = $1 AND status = 'pending')`, returns `nil` (later page will enqueue again); else sets `ready` (`pages_failed == 0`) or `ready_with_gaps` (`pages_failed > 0`) |
| `delete_document_objects` | `data` | `{tenant_id, document_id, source_key, page_count}` | `document_id` | 8 | 5 m | Snoozes while the last reference to the original PDF awaits a verified archive. Deletes the page images and any unshared original, then sets `uploads.purged_at`. |
| `run_import` | `data` | `{tenant_id, import_id}` | `import_id` | 3 | 15 m | Streams CSV from R2; runs dry-run or idempotent `ON CONFLICT (tenant_id, external_ref)` upsert; uploads `error_report.csv` if any row rejected; updates `imports` counts and `status = 'done'` |
| `run_export` | `data` | `{tenant_id, export_id}` | `export_id` | 3 | 30 m | Streams tenant tables + objects to `t/{tid}/exports/{export_id}.tar.gz` via multipart upload; sets `status = 'ready'`, `expires_at = now() + 7 days`; enqueues `send_email` (`export_ready`) |

Synchronous and batch manual extraction accept a completed response with one final text block. Haiku may precede it with thinking or redacted-thinking blocks. The extractor skips those blocks and validates the final JSON before writing page data. A refusal, truncated answer, tool block or second answer fails the request. [Anthropic response format](https://platform.claude.com/docs/en/build-with-claude/thinking)

Manual ingestion reserves the maximum cost of each Haiku request against the
tenant's 150% daily limit, alongside diagnostic and field model requests. The
worker settles the reservation from the provider's reported usage. It delays
a page when the limit prevents a new reservation.

### Periodic jobs

| `Kind` | Queue | Schedule | Timeout | Behaviour |
|---|---|---|---|---|
| `sweep_pending_steps` | `urgent` | Every 30 s | 2 m | Finds `sessions` with `pending_step_lease_until < now()` (limit 50); atomically claims each with a fresh `pending_step_attempt` and runs `brain.NextStep` |
| `abandon_idle_sessions` | `maintenance` | Hourly (`:05`) | 2 m | Finds `sessions` with `status IN ('active', 'concluded') AND last_activity_at < now() - interval '7 days'`; appends `abandoned` (`reason: "idle_timeout"`, `actor: "system"`), sets `status = 'abandoned'`, clears lease |
| `sweep_unreferenced_uploads` | `maintenance` | Hourly (`:15`) | 5 m | Finds `uploads` with `referenced_at IS NULL AND purged_at IS NULL AND created_at < now() - interval '24 hours'` (batch 500); deletes object from R2 and deletes `uploads` row |
| `expire_exports` | `maintenance` | Hourly (`:25`) | 5 m | Finds `exports` with `status = 'ready' AND expires_at < now()`; deletes `archive_key` from R2; sets `status = 'expired'` |
| `cleanup_auth` | `maintenance` | Daily 03:00 UTC | 5 m | Deletes `auth_codes` older than 24 h; deletes `auth_sessions` expired or revoked > 30 days ago; deletes `idempotency_keys` older than 30 days |
| `cleanup_audio_blobs` | `maintenance` | Daily 03:15 UTC | 10 m | Finds `uploads` with `kind = 'audio' AND purged_at IS NULL AND created_at < now() - interval '90 days'`; deletes object from R2, sets `purged_at = now()`, writes audit entry (transcripts in `session_events` remain forever) |
| `anonymize_deactivated_users` | `maintenance` | Daily 03:30 UTC | 5 m | Finds `users` with `active = false AND anonymized_at IS NULL AND deactivated_at < now() - interval '30 days'`; replaces `name = 'Former User'`, `email = 'deleted-' || id || '@anonymized.invalid'`, sets `anonymized_at = now()`, writes audit entry |
| `label_outcomes` | `maintenance` | Hourly dispatch | 2 m | Checks pending fixes once per tenant-local day from day 30. Rechecks marked fixes when new evidence is due (`brain.md` §5) |
| `purge_old_logs` | `maintenance` | Weekly Sun 04:30 UTC | 10 m | Calls `purge_llm_calls(now() - interval '13 months')` and `purge_audit_log(now() - interval '2 years')`; logs row counts |

**Dead-letter policy:** when any job exhausts max attempts, River marks it `discarded`.
Alerts fire per `11-operations.md` (daily digest; phone if > 10/hour). For `run_import`,
`run_export`, and `ingest_document`, the final attempt's error handler also sets the
domain row's `status = 'failed'` and `failure_reason` so the UI never hangs in `running`.

## 3. File validation, EXIF stripping and PDFium sandboxing

| Upload kind | Max bytes | Allowed MIME & magic bytes | Post-upload handling |
|---|---|---|---|
| `photo` | 15 MB | `image/jpeg` (`FF D8 FF`), `image/png` (`89 50 4E 47`), `image/heic` (`ftypheic`/`ftypmif1`) | Decoded and re-encoded to JPEG/PNG on first read (or async on reference) stripping **all** EXIF/GPS/XMP metadata while respecting EXIF orientation; resized to ≤ 1568 px long edge when sent to Claude |
| `audio` | 20 MB (≤ 120 s) | `audio/aac`, `audio/mp4` (`ftyp`), `audio/wav` (`RIFF....WAVE`) | Magic bytes + container duration verified ≤ 120 s before sending to Deepgram |
| `manual` | 200 MB (≤ 2,000 pages) | `application/pdf` (`%PDF-`) | The API checks the SHA-256 of the uploaded bytes. The worker checks magic bytes and opens the file in PDFium. Encrypted PDFs have a clear `failure_reason` |
| `import` | 50 MB (≤ 50,000 rows) | `text/csv` (valid UTF-8, optional BOM stripped) | Streamed line-by-line with `encoding/csv` |

A photo or audio slot must pass byte-level validation before an asset or diagnosis
can reference it. The application checks the actor's upload, decodes or inspects
the object, and marks the slot as verified. The reference transaction checks that
marker. Replaying an already accepted asset or event uses the stored result.

After PDFium returns the page count, the ingest transaction checks the tenant's
remaining page capacity, records the count, inserts pages, and queues page work.
Competing workers for a tenant reserve capacity in sequence. A PDF that would
cross the limit leaves zero pages and page jobs. The worker marks the manual
failed with a reason visible in manual progress. The lead can delete manuals to
free space and retry. A retry returns HTTP 413 immediately when no pages are
available. If there is some space, the worker checks whether the full PDF fits.

**PDFium isolation:** PDF rendering runs **only** in `cmd/worker` (never in `cmd/server`),
under a non-root container UID, with a per-page 30-second context timeout and bounded
worker concurrency (`ingest` queue). The pinned PDFium WebAssembly runtime has no guest
filesystem mounts and a 256 MiB memory limit per operation so a hostile/malformed PDF
cannot take down the API server.

## 4. CSV import specification (UC12, `run_import`)

All CSVs are UTF-8 (BOM tolerated), header row required, unknown columns rejected in dry
run, empty lines skipped, max 50,000 data rows, max 10 KB per row.

| Kind | Columns (`*` = required) | Validation & upsert key |
|---|---|---|
| `sites` | `external_ref*`, `name*` (1..200), `address` (≤ 500) | Upsert on `(tenant_id, external_ref)` |
| `assets` | `external_ref*`, `site_external_ref*`, `manufacturer*` (1..100), `model*` (1..100), `serial` (≤ 100), `refrigerant` (`^R-?[0-9A-Z]+$`), `installed_on` (`YYYY-MM-DD`) | `site_external_ref` must exist in `sites`; keeps an existing family when manufacturer and model are unchanged, otherwise auto-matches `equipment_models.model_pattern` with the same rule as nameplate matching (anchored, longest pattern wins); upsert on `(tenant_id, external_ref)`; rejects serial clash against a different asset |
| `jobs` | `external_ref*`, `asset_external_ref*`, `opened_at*` (RFC 3339 or `YYYY-MM-DD` in tenant TZ), `closed_at` (optional, ≥ `opened_at`), `reported_fault` (≤ 2000), `resolution_notes` (≤ 4000), `assigned_email` | `asset_external_ref` must exist in `assets`; `source = 'import'`; if `closed_at` set then `status = 'closed'`, else `status = 'open'`; upsert on `(tenant_id, external_ref)` |

- **Dispatch.** Open work orders require a reported fault, an active company member’s email and no resolution. A supplied email is matched without case differences, in the importing company only. Closed history may omit the email and preserves an existing assignment. The importer cannot change a unit, replace an existing assignee, reopen a job or overwrite recorded field work. Resolve a conflict from the work order.
- **Work saved after preview.** A session, repair or follow-up protects the
  work order even when it is still open. Recheck after locking the job on
  apply. Reject a changed row, including a closure. An identical row is
  still a no-op.
- **Batching:** `apply` mode commits in batches of 500 valid rows; the uploaded file must have a completed dry run of the same kind before apply. Re-importing an
  unchanged file reports `rows_created = 0, rows_updated = 0` (comparing values before
  updating so `version` does not churn on no-op re-imports). Each committed batch records its progress and rejected rows so a worker retry resumes from the last commit.
- **Asset serials:** Dry run and apply check serial ownership in file order. A later row can use a serial an earlier accepted row released. A rejected row leaves ownership as it was. Each dry-run batch checkpoints its proposed serial changes without changing asset records. A retry of a legacy partial asset dry run rebuilds the preview from the first row. A completed asset preview from an older worker requires a new dry run before starting a new apply. Drain older `run_import` workers before handing their retries to new workers. An overlapping old worker cannot approve the restarted preview, but its final failure handler can still mark the run failed.
- **Unit identity.** A CSV can fill in a missing serial. Once a unit has a
  work order, reject changes to its make or model (except case), and changes
  to or removal of a known serial. Check again at apply. The rejected row
  does not free the old serial for use by a later row. Correct typos on the
  individual asset after checking its history. Give a replacement a new
  external reference.
- **Missing serials.** The asset preview and applied result count valid new or
  changed rows with blank serials. Show the first eight affected CSV row
  numbers, with the header counted as row 1. A blank serial can remove a
  previous value. A rejected or unchanged row does not affect the count.
  Save the warning and batch progress together. Omit counts when an older
  worker did not check the whole file. Keep the original CSV out of this
  summary.
- **File identity:** The first full dry-run download records the SHA-256 of the original CSV before processing rows. Each apply request takes its expected digest from the latest completed dry run of that upload and import kind. Every worker attempt checks the full file before it resumes a batch. A changed source fails the import and keeps the counts for batches already committed. To import a corrected CSV, upload it under a new key and run a fresh preview. Migration 87 preserves older previews with a client checksum that the previous worker verified. Older previews without one need a fresh dry run.
- **Error report:** if `rows_rejected > 0`, worker writes
  `t/{tenant_id}/imports/{import_id}_errors.csv` containing `row_number`, all original
  columns and an appended `error` column with plain-English reasons; exposed as
  `Import.error_report_url` (10-minute presigned GET URL). Spreadsheet formula prefixes are escaped with an apostrophe in downloaded cells only. Correct the original file and run a fresh preview.

## 5. Tenant export archive specification (UC16, `run_export`)

Generated by streaming directly into a gzip-compressed tar archive uploaded to
`t/{tenant_id}/exports/{export_id}.tar.gz` via S3 multipart upload (never buffering the
whole archive in RAM):

```text
ductdelta-export-<export_id>/
├── manifest.json                 {schema_version, exported_at, tenant_id, tenant_name, table_counts, file_count}
├── tables/
│   ├── tenant.ndjson             1 line (this tenant's metadata)
│   ├── users.ndjson              active + deactivated users (no token hashes)
│   ├── manual_contacts.ndjson    company's saved contact for gaps
│   ├── sites.ndjson
│   ├── assets.ndjson
│   ├── equipment_models.ndjson   models this tenant contributed to the catalogue
│   ├── documents.ndjson
│   ├── document_models.ndjson
│   ├── jobs.ndjson
│   ├── job_reopenings.ndjson     reason and visit type for each reopening
│   ├── job_follow_ups.ndjson
│   ├── sessions.ndjson
│   ├── session_events.ndjson
│   ├── lead_requests.ndjson
│   ├── fix_records.ndjson
│   ├── fix_reviews.ndjson      private evidence, team notes and reported minutes
│   ├── parts_used.ndjson
│   ├── refrigerant_log.ndjson
│   ├── callbacks.ndjson
│   ├── imports.ndjson
│   └── audit_log.ndjson
└── files/
    ├── manuals/<document_id>.pdf
    ├── photos/<upload_basename>
    └── audio/<upload_basename>   (non-purged clips < 90 days old)
```

Only one export can be queued or running for a tenant. A retry with the original export ID returns its current record. An archive is available for seven days and each download URL expires after at most ten minutes.

Final offboarding exports use the same archive worker. The owner CLI controls
download access and the worker skips the standard administrator email. The worker
hashes the compressed bytes sent to storage and commits the SHA-256 with
the ready state after multipart upload completes. The export API and admin page
expose the digest so a recipient can check the downloaded file. Older ordinary
exports can still be downloaded and have no recorded digest. The offboarding
command verifies the downloaded file against the worker’s digest before
publishing it locally or recording a download.

For each source object, the worker checks the exact byte count recorded in the
database snapshot. It hashes manuals while streaming them into the archive
and compares the result with the matching SHA-256 recorded on the document
and upload. It verifies any recorded photo or audio SHA-256 on the original
bytes before stripping metadata. Historical media without a digest still
receives the byte-count check. An integrity failure stops the export and
aborts any active multipart upload. Only a successful attempt can mark the
export ready or queue its notification.

Exported photos keep their dimensions and orientation and lose EXIF, GPS and XMP metadata. Exported audio keeps its frames and timings while its container metadata is removed. Internal creation fingerprints are omitted from entity records.

Derived rebuildable artifacts (`pages` PNGs/embeddings, `fault_codes`, `parts`,
`auth_codes`, `auth_sessions`, `idempotency_keys`) are excluded from the export archive.

## 6. Transactional email contract (`internal/providers/email`)

River jobs have a durable submission record keyed by a SHA-256 reference. The record has
the provider, attempt claim, submission status and receipt ID. It holds no message body,
recipient or sign-in code. A worker commits its claim before calling the provider.

- [Resend](https://resend.com/docs/dashboard/emails/idempotency-keys) deduplicates an identical
  request for 24 hours. Retry an unknown submission only within that window and with the same
  configured sender and API-key scope.
- [Postmark](https://postmarkapp.com/support/article/what-is-an-idempotency-key) has no send
  idempotency key. The worker sends the reference as searchable
  [message metadata](https://postmarkapp.com/support/article/1125-custom-metadata-faq).
- [Amazon SES](https://docs.aws.amazon.com/ses/latest/dg/troubleshoot-error-messages.html) can
  accept a message before returning a timeout or server error. The worker disables SDK retries
  and attaches the reference as a message tag. Enable
  [event publishing](https://docs.aws.amazon.com/ses/latest/dg/monitor-using-event-publishing.html)
  with `EMAIL_SES_CONFIGURATION_SET` for operator reconciliation.

A definite throttle response allows a retry. A Postmark or SES timeout, broken response,
or interrupted claim stays held. A provider switch cannot release an ambiguous submission.
Use the reference in the River error or `admin email-delivery show` to find positive acceptance
evidence. For Postmark, search `GET /messages/outbound?count=10&offset=0&metadata_ductdelta_ref=REF`.
For SES, find the send event tagged `ductdelta_ref`. Run
`admin email-delivery reconcile --ref REF --provider PROVIDER --message-id RECEIPT`
only after matching that evidence. An empty search leaves the submission held. A technician can
request a new sign-in code when the previous code does not arrive. A submission receipt confirms
provider acceptance. The provider's delivery event is required to establish delivery.


Every email has both `text/plain` and minimal `text/html` templates in
`internal/providers/email/templates/` (`go:embed`), no tracking pixels, and sets
`Idempotency-Key` on the provider API call:

| Template | Trigger | Subject | Required content |
|---|---|---|---|
| `sign_in_code` | UC1 (`POST /v1/auth/email/start`) | `Your DuctDelta sign-in code: {{.Code}}` | 6-digit code, 10-minute expiry notice, "Ignore if you didn't request this" |
| `user_invite` | UC11 (`POST /v1/users`) | `You've been invited to {{.TenantName}} on DuctDelta` | Role, web sign-in link (`{{.BaseURL}}/app/sign-in?email={{.Email}}`), instruction to request a 6-digit code |
| `export_ready` | UC16 (`run_export` completes) | `Your DuctDelta data export is ready` | Link to `/admin/exports/{{.ExportID}}` (requires admin sign-in — never puts a raw presigned R2 URL directly in email), 7-day expiry notice |
