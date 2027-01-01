# 11 Operations, failure and recovery

## Deployment

1. CI on every PR: `gofmt` check, `go vet`, `golangci-lint`, `go test ./...` (with
   disposable clusters), `govulncheck`, site tests and build, axe on key pages.
2. CI exercises the packaged server, worker and admin CLI against a private PostgreSQL socket. After Go, site, schema and OpenAPI checks pass on `main`, build the shared Fly image tagged with the full commit SHA.
3. Run the candidate admin CLI as `ductdelta_owner` over a private proxy. For pending reviewed expansions, require a fresh completed volume snapshot, apply transactional migrations and verify history before deployment. Stop on failure or changes that require coordination. See [automatic releases](../ops/deployment.md#automatic-releases-from-main).
4. Rolling deploy of server and worker; `/readyz` checks **only** PostgreSQL
   reachability and expected migration version (never external AI providers, so
   degraded mode stays serving if Claude/Voyage/Deepgram are down); `/healthz`
   checks process liveness.
5. On SIGTERM, the server closes its listener and diagnostic streams. Ordinary
   requests already in progress can finish within `SHUTDOWN_TIMEOUT` (default 30 s).
   At the deadline it closes remaining connections. Clients retry unconfirmed edits
   with the same idempotency key. River workers stop fetching and finish or release their jobs.
6. For an expand-only rollback, redeploy the previous server. Reuse the
   previous worker when it still enforces the current cleanup rules. From
   migration 88, keep the archive-aware worker and owner cleanup CLI in
   service during a server rollback. If that cleanup image is unavailable,
   stop workers with primary storage credentials and suspend offboarding.
   Follow the [archive cutover runbook](../ops/deployment.md#original-upload-disposition).
   Contract steps ship after the new code has been live for a full release.
   Starting with migration 43, each migration commits its Goose history and
   `schema_compatibility.release_head` together. After an interrupted older deployment,
   the owner checks the applied history before acknowledging any committed migrations
   that the old migrator missed.
   Readers require every embedded migration and accept newer migrations through the
   recorded head. A contract migration advances `minimum_reader` and `release_head`
   together. An older admin binary rejects a newer migration history.
   For migrations 98–105, also keep the current worker and owner CLI. A
   server that predates these changes can pass readiness while missing
   evidence checks, technician stops and follow-up protections. Drain old
   instances before returning field and office traffic to service. Follow
   the [field rollout procedure](../ops/deployment.md#field-work-and-repair-review).
7. Mobile: JavaScript-only fixes via EAS Update; native changes through store builds;
   the server keeps supporting the previous app version (426 only for retired ones).
8. Prompts ship with code. A prompt or retrieval change needs a bench run in its PR
   showing no regression on accuracy and 100% safety compliance.

## Monitoring and alerts

| Signal | Alert when | Goes to |
|---|---|---|
| External uptime check (`/healthz`, `/app/sign-in`) | 2 consecutive failures | Phone |
| API error rate (5xx) | > 2% over 5 min | Phone |
| Step card p95 latency | > 25 s over 15 min | Email |
| Claude / Voyage / Deepgram error rate | > 10% over 5 min (enters degraded mode automatically) | Phone |
| River: dead jobs | Any | Email (daily digest) and phone if > 10/hour |
| River: queue age | Oldest available job > 15 min | Email |
| Pending-step leases expired | > 5 in 10 min | Email |
| LLM spend | Day > 80% of daily budget; any tenant over its budget | Phone |
| Database storage | > 70% (email), > 85% (phone) | — |
| Object storage growth | Unusual daily growth (> 3× 7-day average) | Email |
| Backup job | Failed or missing | Phone |

Logs are structured JSON (`request_id`, `tenant_id`, `user_id`, `session_id`, `event_seq`,
`method`, `route`, `status`, `duration_ms`; never message content, readings, or photos).
Prometheus metrics (low-cardinality labels only — **never** `tenant_id`, `user_id`, or
`session_id` in metric labels):

- `ductdelta_http_requests_total{route, method, status_class}` and `ductdelta_http_duration_seconds{route}`
- `ductdelta_step_generation_duration_seconds{outcome}` (`card`, `superseded`, `error`, `escalated`)
- `ductdelta_step_safety_actions_total{action}` (`safety_injected`, `unverified_citation`, `conclude_downgraded`, `bypass_regenerated`, `escalated`)
- `ductdelta_llm_calls_total{purpose, model, outcome}` and `ductdelta_llm_cost_usd_total{purpose, model}`
- `ductdelta_river_jobs_total{kind, state}` and `ductdelta_river_queue_oldest_seconds{queue}`
- `ductdelta_storage_used_percent` and `ductdelta_storage_observation_age_seconds` (worker)
- `ductdelta_pending_leases_expired_total` and `ductdelta_sse_streams_active`
- Alert on an increase in `ductdelta_model_budget_warnings_total`. The corresponding `model_budget_alert` audit entry identifies the tenant, its local calendar day, spend and budget. The database records one warning per tenant per day.

**Scheduled retention jobs (River periodic):** `sweep_pending_steps` (every 30 s),
`abandon_idle_sessions` (hourly, 7-day threshold on `active`/`concluded`),
`sweep_unreferenced_uploads` (hourly, > 24 h), `cleanup_auth` (daily: auth codes > 24 h,
expired/revoked auth sessions > 30 d, `idempotency_keys` > 30 d), `expire_exports`
(hourly: delete R2 archives > 7 d, mark `expired`), `cleanup_audio_blobs` (daily: delete
R2 audio > 90 d), `anonymize_deactivated_users` (daily: > 30 d), `purge_old_logs`
(weekly: `purge_llm_calls` > 13 months, `purge_audit_log` > 2 years), and `label_outcomes`
(daily, 30/90-day windows). OpenTelemetry traces added when needed. Full River queue/job
parameters are fixed in [15-jobs.md](15-jobs.md); environment config, connection pooling,
`LISTEN` multiplexing, `cmd/admin`, packaging, and k6 load tests are in [18-runtime.md](18-runtime.md).

## Failure handling

| Failure | Automatic behaviour | Needs a person when |
|---|---|---|
| Claude slow | Stop each attempt after 30 s without model content or terminal progress. The engine may retry twice within the shared 120 s generation window, with tenant admission for each attempt. Keepalive pings do not extend the timeout. | Sustained: consider lower effort or a model change |
| Claude down or refusing | Eligible transient failures can retry. A refusal stops automatic retries. Keep the full reservation for any attempt without final usage. After failure, publish an error while the generation is active. Library search, fault codes, capture and close-out remain available. | Over 30 min: post a status note to the pilot |
| Voyage down | Ingestion pauses its embed jobs (River retries with backoff); search falls back to text-only ranking | Over 24 h |
| Deepgram down | App falls back to typing | — |
| Email provider down | Sign-in codes retried via River; existing sessions unaffected | Over 1 h: switch provider key |
| Server process dies mid-write | The transaction rolls back; the client retries idempotently; pending steps recovered by the lease sweep | — |
| Worker dies mid-job | River re-runs it after the lease; jobs are idempotent | Job reaches *dead* after 5 attempts |
| Database unavailable | `/readyz` fails; server returns 503; the mobile outbox keeps queueing | Always (managed provider incident or failover) |
| Database storage filling | Alert at 70/85%; ingestion pauses at 90% (uploads refused with a clear message) | Increase storage or purge |
| Object storage unavailable | Uploads fail and the app retries; viewing pages fails gracefully with text-only pages | Over 1 h |
| Deploy fails readiness | Rollout halts; old instances keep serving | Fix forward or roll back |
| Bad prompt release (quality drop) | Bench gate prevents most; `feedback` reports spike | Roll back the image |
| Runaway cost | Per-tenant budget alert at 80%, hard stop at 150% | Always |

## Backups

| What | How | Retention | Stored |
|---|---|---|---|
| PostgreSQL | Managed continuous archiving with PITR | 14 days PITR | Provider |
| PostgreSQL | Nightly logical dump (`pg_dump -Fc`), encrypted | 35 days | Separate R2 bucket in another account, write-only credentials |
| Object storage | Copy objects to immutable, timestamped keys in a separate account before deletion or replacement. Record their SHA-256 digests and lock the backup prefix against changes. | 30 days | Separate R2 backup bucket |
| Configuration | Infrastructure and env var names in the repo; secrets exported to the password manager on change | — | Owner |

### Managed database storage pressure

Use the managed database provider's actual volume-used percentage and observation
UTC timestamp. Configure staging alerts at 70% and 85% and connect the trusted
operator workflow to record observations at and after the 90% threshold. Alert
and metric wiring for the provisioned staging provider still needs verification.

Run the command with `DATABASE_OWNER_URL` set.

```sh
go run ./cmd/admin record-storage-usage --used-percent 90.12 --observed-at 2026-12-08T02:00:00Z
```

A reading of at least 90% pauses new upload URLs and manual/CSV ingestion. New
uploads and registrations receive HTTP 503 with `storage_pressure` and `Retry-After`.
Acknowledged manual registrations still replay without changes. Existing uploads
with an unexpired signed URL can finish sending their bytes. Sign-in, reads, and
cleanup remain available. Running jobs can finish their admitted work. Queued stages
check again after one minute without spending retry attempts. Report a newer reading
below 90% to resume. Older readings cannot overwrite a newer one. The application
allows ingestion until the first reading. A recorded high reading remains in force
until a newer healthy one arrives, so monitor the age of the provider signal.
The worker publishes the last reading as `ductdelta_storage_used_percent` and its
age as `ductdelta_storage_observation_age_seconds`. Alert when the age exceeds the
provider's reporting interval plus a margin while usage is above 70%.

## Archiving originals before removal

The backup process copies original manuals and attached photos that are pending
physical removal. It verifies primary bytes against the upload's SHA-256 and
count, creates an immutable key in a separate backup account and hashes the
destination bytes before recording a receipt. An explicit legacy-photo mode
validates the existing image and records the first observed SHA-256 where older
rows lack one. The original PDF remains on primary storage while River waits
for verification. Final offboarding holds the entire tenant purge on missing or
failed archive receipts. Each physical purge attempt requires a copy less
than 120 hours old. When an interrupted purge has already removed a primary
object, the backup operator can renew the receipt by verifying and copying
the previous generation from the same archive bucket.

The [deployment runbook](../ops/deployment.md#original-upload-disposition)
defines the roles, commands, 35-day prefix lock and checks on the actual
provider account. A disposition copy covers the primary removal path. It does
not establish continuous offsite protection beginning at upload acknowledgement.

## Proving restores work

Monthly, and before the pilot (M13), `scripts/restore-drill.sh`:

1. Retrieve the nightly dump and its table-count manifest from the same snapshot.
   Choose an acknowledged manual PDF or a photo whose upload has a recorded SHA-256
   and an asset or diagnosis attachment at that snapshot. Media verification records
   the digest of the original uploaded bytes. An older upload may lack a digest until
   it is verified again. Use a manual for a snapshot that lacks a photo digest.
   Retrieve the object by its immutable backup key and
   obtain its SHA-256 from the backup manifest. R2 provides retention locks. Its S3 API does not provide bucket versioning. [R2 compatibility](https://developers.cloudflare.com/r2/api/s3/api/) · [Bucket locks](https://developers.cloudflare.com/r2/buckets/bucket-locks/).
2. Run `scripts/restore-drill.sh dump expected-counts.tsv recovered-object expected-sha256`.
   The command verifies the object digest and restores the dump to a disposable local
   PostgreSQL 18 cluster that listens only on a Unix socket. It reconciles the restored
   counts, then checks the recovered object's SHA-256 and byte count against a retained
   upload and its same-tenant document or attachment in that snapshot. Both checks run
   before migrations. The object check matches content, so identical bytes at several
   keys can match more than one upload. Set `TMPDIR` to a directory on an encrypted
   filesystem when handling decrypted backups.
3. The smoke checks create a fresh synthetic tenant after reconciliation. The runtime role
   signs in with a local email code, reads the synthetic manual page and opens a session.
   The command reports the outcomes without printing restored records.
4. Record the date, dump age, restore duration, row-count reconciliation and outcome in
   `ops/restore-log.md`. A failure is an incident. Restores over four hours break the RTO in 03.

Run `scripts/restore-drill.sh` without arguments to generate and restore a disposable
synthetic backup. With `-tags smoke`, `TestRestoreFileArguments` verifies the
four-argument command against separately generated local fixture files.

Run `just pitr-drill` to rehearse a point-in-time restore on disposable PostgreSQL 18
with pgvector and the PostgreSQL `basic_archive` module. The test takes a physical
base backup, commits two edits around a database timestamp and archives their WAL.
After the primary is removed, it verifies the base backup, replays the WAL to the
chosen time on a private socket and checks both edits and their retry receipts.

Quarterly, repeat that boundary check on managed PostgreSQL with continuous archiving.
Use a dedicated synthetic tenant and a separate restore instance. Record the age of
the latest recoverable transaction and the elapsed time from the restore request
through sign-in, manual viewing and session creation. Compare them with the five-minute
recovery point and four-hour recovery time in [the quality targets](03-quality.md).

## Verification matrix (how each supported path is verified)

| Path | Automated check | Manual check |
|---|---|---|
| Sign in, roles, tenant isolation | Handler and RLS tests on disposable clusters | Security review (M13) |
| Manual ingestion | River and PDFium ingest a synthetic fault table through both provider adapters. Run `just ingest-live` to exercise Haiku and Voyage with staging keys. | Upload a real manual in staging |
| Search | Ranking tests on synthetic pages; k6 latency test | — |
| Step generation and safety | Domain unit tests; bench (synthetic in repo, private set locally) | Usability test |
| Duplicates, retries, interruptions | Tests for T1–T7, double submit, lease expiry, superseded cards | — |
| Offline sync | `/v1/sync` replays 20 edits after a server kill midway through the batch and an immediate PostgreSQL restart. The check compares every result, both job versions and the receipt count. | Per mobile release, test the native outbox on a phone through airplane mode, app kill, reboot and reconnect. |
| Close-out and review | Handler tests incl. version conflicts | — |
| Outcome labelling | Worker tests with synthetic histories | Lead spot-check of 20 labels |
| CSV import | Parser tests incl. bad rows and re-import idempotency | — |
| Deploy and rollback | `just rollout-drill PREVIOUS_IMAGE CANDIDATE_IMAGE` checks two local images, readiness during migration, both workers, an authenticated edit and its replay after rollback. | Rehearse the release through staging ingress before the pilot. |
| Backup and restore | Monthly restore drill | Quarterly PITR drill |
