# 18 Runtime, pooling, CLI, packaging and load testing

This document fixes every operational, configuration, pooling, packaging, CLI, and
verification detail needed to build and run `cmd/server`, `cmd/worker`, `cmd/admin`,
and `loadtest/` in production.

## 1. Environment variable catalog (`internal/config`)

Each binary reads the settings for its command. `config.Load` validates command
settings at startup. Provider constructors validate their connection settings.

| Variable | Binaries | Required | Default | Secret | Validation / Notes |
|---|---|---|---|---|---|
| `HTTP_ADDR` | server | No | `:8080` | No | `host:port` |
| `BASE_URL` | server, worker | Yes (prod) | `http://localhost:8080` | No | Valid `http(s)://` origin; drives HSTS, secure cookies, email links |
| `SHUTDOWN_TIMEOUT` | server, worker | No | `30s` | No | Positive Go duration (`1s..120s`) |
| `LOG_FORMAT` | all | No | `json` | No | `json` or `text` (local dev) |
| `LOG_LEVEL` | all | No | `info` | No | `debug`, `info`, `warn`, `error` |
| `DATABASE_URL` | server, worker | Yes | — | Yes | PostgreSQL 18 DSN as **`ductdelta_app`** (non-owner, `NOBYPASSRLS`) |
| `DATABASE_OWNER_URL` | admin | Owner commands | — | Yes | PostgreSQL 18 DSN as **`ductdelta_owner`** for migrations, provisioning and offboarding |
| `DB_MAX_CONNS` | server, worker | No | `15` (server) / `10` (worker) | No | Integer `2..100` |
| `DB_MIN_CONNS` | server, worker | No | `2` | No | Integer `0..DB_MAX_CONNS` |
| `AUTH_CODE_SECRET` | server, worker | Yes (M2+) | — | Yes | Hex/base64 ≥ 32 random bytes for HMAC-SHA256 sign-in codes, web CSRF and authenticated encryption of queued codes |
| `TRUSTED_PROXY_CIDRS` | server | No | `""` | No | Comma-separated CIDRs allowed to supply `Fly-Client-IP`/`X-Forwarded-For` |
| `MIN_MOBILE_APP_VERSION` | server | No | `1.0.0` | No | Semver; lower `X-App-Version` receives `426` |
| `ANTHROPIC_API_KEY` | server, worker, bench | Yes (non-fake) | — | Yes | Anthropic API key |
| `VOYAGE_API_KEY` | server, worker, bench | Yes (non-fake) | — | Yes | Voyage AI API key |
| `SYNTHETIC_PROVIDER_ORIGIN` | server, worker | No | — | No | Load environments only. Explicit `http://127.0.0.1:port`. Requires Anthropic and Voyage keys to be unset. Uses synthetic diagnostic and query-embedding responses |
| `DEEPGRAM_API_KEY` | server | Yes (R1+) | — | Yes | Deepgram pre-recorded API key |
| `EMAIL_PROVIDER` | worker | No | `resend` | No | `resend`, `postmark`, `ses`, or `log` (dev only) |
| `EMAIL_API_KEY` | worker | Resend/Postmark | — | Yes | Resend API key or Postmark server token |
| `EMAIL_SES_REGION` | worker | SES, if AWS configuration has no region | AWS configuration | No | SES sending region. The AWS SDK resolves credentials using the standard chain, including workload roles |
| `AWS_REGION` | worker | No | — | No | First region fallback when `EMAIL_SES_REGION` is empty |
| `AWS_DEFAULT_REGION` | worker | No | — | No | Second region fallback. If all three variables are empty, the SES adapter uses the AWS SDK configuration |
| `EMAIL_SES_CONFIGURATION_SET` | worker | No | — | No | SES configuration set for correlated send and delivery events |
| `EMAIL_FROM` | worker | Yes (prod) | `DuctDelta <no-reply@notify.ductdelta.com>` | No | Verified sender |
| `BLOB_ENDPOINT` | server, worker, admin | Primary storage | — | No | S3/R2 endpoint URL |
| `BLOB_REGION` | server, worker, admin | No | `auto` | No | `auto` for R2 |
| `BLOB_BUCKET` | server, worker, admin | Primary storage | — | No | Primary tenant object bucket |
| `BLOB_ACCESS_KEY` | server, worker, admin | Primary storage | — | Yes | S3/R2 access key ID |
| `BLOB_SECRET_KEY` | server, worker, admin | Primary storage | — | Yes | S3/R2 secret access key |
| `WORKER_PROFILE` | worker | No | `pilot` | No | `pilot` for one worker or `design-point` on each of two workers. [River queue limits](15-jobs.md#1-river-queues-and-worker-concurrency) |
| `INGEST_USE_BATCH` | worker | No | `false` | No | Enable Anthropic Message Batches API for > 20-page manuals |
| `MAX_CONCURRENT_STEPS_PER_TENANT` | server, worker | No | `20` | No | Matches `03-quality.md` §Limits |
| `METRICS_ADDR` | server, worker | No | `:9090` | No | Internal-only Prometheus `/metrics` listener (not internet-exposed) |

The admin commands `offboarding-export download` and `offboard-tenant` use
the primary storage settings. Run `archive-originals` in the isolated backup
environment. It reads the restricted `ductdelta_backup` DSN from
`ARCHIVE_DATABASE_URL` (required, secret) and the following two sets of storage
settings. The source and destination must use distinct account endpoints and
credentials. Set `TMPDIR` to the backup operator's private encrypted scratch
volume for temporary copies. [Archive provisioning and retention](../ops/deployment.md#original-upload-disposition)

| Source variable | Destination variable | Required | Default | Secret | Purpose |
|---|---|---|---|---|---|
| `ARCHIVE_SOURCE_ENDPOINT` | `ARCHIVE_DESTINATION_ENDPOINT` | Yes | — | No | HTTPS account URL with no bucket path. Loopback tests can use HTTP |
| `ARCHIVE_SOURCE_REGION` | `ARCHIVE_DESTINATION_REGION` | No | `auto` | No | S3 signing region |
| `ARCHIVE_SOURCE_BUCKET` | `ARCHIVE_DESTINATION_BUCKET` | Yes | — | No | Primary originals and retained copies |
| `ARCHIVE_SOURCE_ACCESS_KEY` | `ARCHIVE_DESTINATION_ACCESS_KEY` | Yes | — | Yes | Bucket-scoped access key ID |
| `ARCHIVE_SOURCE_SECRET_KEY` | `ARCHIVE_DESTINATION_SECRET_KEY` | Yes | — | Yes | Secret for the corresponding access key |

The on-demand live benchmark reads `DUCTDELTA_RUN_LIVE_BENCH`,
`DUCTDELTA_BENCH_CASES_DIR`, `DUCTDELTA_BENCH_RESULTS_DIR` and
`DUCTDELTA_BENCH_MAX_USD`. Private hybrid runs also use
`DUCTDELTA_BENCH_PRIVATE_CORPUS` and `DUCTDELTA_BENCH_VOYAGE_MAX_USD`.
The bench validates its fixtures and spending ceilings before it calls a
provider. [Defaults and private benchmark setup](../evals/README.md#provider-backed-benchmark)

For the one-page manual ingestion check, `just ingest-live` sets `DUCTDELTA_RUN_LIVE_INGEST=1` and requires `ANTHROPIC_API_KEY` and `VOYAGE_API_KEY`. It uses disposable PostgreSQL and synthetic manual data. A run permits up to two Haiku requests and one Voyage document embedding, including retries. The check requires a rendered page, the extracted E33 fault code, a stored 1,024-dimensional embedding and settled model usage for both classification and extraction. The ordinary Go suite exercises the same path against loopback HTTP providers.

Marketing site (`apps/site`) uses its own isolated variables (`DUCTDELTA_RESEND_API_KEY`,
`DUCTDELTA_RESEND_FROM`, `DUCTDELTA_EMAIL_REPLY_TO`) and never shares `DATABASE_URL`.

## 2. PostgreSQL connection pool budget and `LISTEN` multiplexer

### Pool sizing

PostgreSQL `max_connections` on a small managed instance is typically 100. Sizing keeps
headroom for migrations, backups, and rolling deploys (2× instances briefly during rollout):

| Consumer | Pilot (1 server + 1 worker) | Design point (3 servers + 2 workers) |
|---|---|---|
| `cmd/server` `pgxpool` | 15 per instance (15) | 20 per instance (60) |
| `cmd/server` dedicated `LISTEN` hub | 1 per instance (1) | 1 per instance (3) |
| `cmd/worker` `pgxpool` (incl. River) | 10 per instance (10) | 15 per instance (30) |
| Rolling-deploy headroom + admin/backup | ~30 | ~60 |
| **Total peak** | **~56 (fits 100 `max_connections`)** | **~153 (size PG ≥ 250 `max_connections`)** |

Because `LISTEN`/`NOTIFY` and River require session-level features, connect directly to
PostgreSQL (or a session-mode pooler), **never** through a transaction-mode pooler.

### Single-connection `LISTEN` multiplexer (`internal/store/notify.go`, ADR-14)

Each `cmd/server` instance maintains **one** dedicated `pgx.Conn` (outside `pgxpool`) for
all SSE streams on that instance:

1. **Subscribe (`Subscribe(ctx, sessionID)`):** acquires hub mutex, creates a buffered Go
   channel (cap 32) for the subscriber. When subscriber count for `sessionID` transitions
   `0 → 1`, executes `LISTEN session_<hex32>` on the dedicated connection **before**
   returning to the SSE handler.
2. **Replay-after-listen:** only after `Subscribe` returns does the SSE handler query
   `session_events WHERE seq > last_event_id` (guaranteeing zero missed events between
   `POST /events` and `GET /stream`).
3. **Fan-out:** one background goroutine loops on `conn.WaitForNotification(ctx)` and
   forwards thin JSON payloads (`{type:"progress", stage, detail}`, `{type:"card", seq}`,
   `{type:"superseded", for_seq}`, `{type:"error", seq}`) non-blockingly to each
   subscriber channel. On full buffer (slow client), marks the subscriber dirty so it
   re-syncs from DB.
4. **Unsubscribe:** when subscriber count drops `1 → 0`, executes `UNLISTEN session_<hex32>`.
5. **Reconnect on PG drop:** if `WaitForNotification` errors, the hub reconnects with
   backoff (0.5 s → 5 s), re-issues `LISTEN` for every active session in its map, and
   sends a synthetic `resync` signal to every active subscriber so each stream immediately
   replays any events stored during the disconnect.

## 3. Operator CLI (`cmd/admin`)

Owner commands use `DATABASE_OWNER_URL`. The archive command uses
`ARCHIVE_DATABASE_URL` as the restricted backup login. Both run outside HTTP.
Exit code `0` means success, `1` means a runtime error, and `2` means invalid flags.

| Command | Flags | Behaviour |
|---|---|---|
| `admin migrate up` | — | Runs embedded goose migrations forward to head (release step before deploy) |
| `admin migrate status` | — | Prints current and pending migration versions |
| `admin record-storage-usage` | `--used-percent`, `--observed-at` (RFC3339) | Stores the actual managed-volume usage observation. At 90% or above, new uploads and ingestion pause until a newer healthy reading |
| `admin email-delivery show` | `--ref` | Prints durable submission state and a provider receipt when known |
| `admin email-delivery reconcile` | `--ref`, `--provider`, `--message-id` | Records independently confirmed provider acceptance for a held or interrupted send. Never resubmits it |
| `admin provision-tenant` | `--name`, `--tz`, `--units` (`imperial`\|`metric`), `--budget` (default `50`), `--admin-email`, `--admin-name` | Creates tenant + first active `admin` user in one transaction; prints tenant ID; enqueues invite email |
| `admin mark-offboarding` | `--tenant-id`, `--confirm=<tenant-name>`, `--request-ref` | Records the verified signed request reference, immediately blocks sign-in and revokes live sessions |
| `admin offboarding-export prepare` | `--tenant-id`, `--confirm`, `--request-ref` | Queues or reports the current final export. Prints the export ID and state |
| `admin offboarding-export download` | `--tenant-id`, `--confirm`, `--request-ref`, `--export-id`, `--output` | Checks the downloaded bytes against the worker’s published SHA-256, writes a new mode-0600 file and prints the digest |
| `admin offboarding-export record` | `--tenant-id`, `--confirm`, `--request-ref`, `--disposition=delivered\|declined`, `--evidence-ref`; for delivery, `--export-id` and `--sha256` | Attests documented delivery or the owner's documented decline. Ends CLI download access |
| `admin offboard-tenant` | `--tenant-id`, `--confirm=<tenant-name>` | Requires the final export disposition, waits out live upload URLs and running jobs, and holds final deletion until the original uploads have verified archives |
| `admin archive-originals` | `--limit=20`, `--verify-legacy-photos` (optional) | Runs with a separate backup login and the storage settings in the [deployment runbook](../ops/deployment.md#original-upload-disposition). Copies and verifies a batch of pending originals. |
| `admin seed-catalogue` | `--file=scripts/seed-catalogue.json` | Idempotently inserts global `manufacturers` and `equipment_models` (`ON CONFLICT DO NOTHING`) |
| `admin backfill-embeddings` | `--tenant-id` (optional), `--batch=200` | Enqueues `embed_page` River jobs for all `pages WHERE status = 'done' AND embedding IS NULL` (uses `pages_unembedded` index) |
| `admin backfill-search-vectors` | `--tenant-id` (optional), `--batch=200` | Builds missing search projections from stored embeddings on pgvector 0.8.1 or 0.8.7 without provider calls. A later run can revisit locked pages skipped by the command. Search uses the exact source path while a projection is missing |
| `admin rebuild-session-states` | `--state-version=<n>`, `--batch=200` | Replays `session_events` through `domain.Reduce` for sessions with `state_version < n` and updates cached `sessions.state` |

### Final tenant export

1. Verify the tenant owner's signed request and recipient through the approved
   support process. Keep the request, authorization and communication evidence
   in that restricted system. Use opaque case references in command flags.
2. Run `mark-offboarding` with the request reference. For a tenant marked by an
   older release, rerun the command with the verified request reference. The
   same reference is required for later handoff commands.
3. Offer the archive to the verified recipient. If accepted, run
   `offboarding-export prepare` and repeat it until the export is ready. A
   failed or expired export can be prepared again. Preparation waits for running
   tenant jobs and stops queued tenant work so it cannot change the final
   snapshot. Download into a private directory and transfer the archive through
   the approved secure channel. The command publishes the local file only after its
   SHA-256 matches the one the worker recorded when it produced the archive.
4. Obtain confirmation of receipt. Run `offboarding-export record` using
   `delivered`, the export ID, its SHA-256 and the confirmation reference.
   If the owner declines, use `declined` and the decline reference. An identical
   record command can be retried. Keep the archive local only as long as the
   approved transfer requires.
5. Run `offboard-tenant`. A failed purge leaves the disposition in place for a
   retry. Process pending originals in the separate backup environment, then
   run `offboard-tenant` again. Repeat within the 30-day offboarding window.
   The ordinary seven-day archive expiry applies to final exports as well. Recording a disposition
   ends application download access. An archive downloaded and verified before
   expiry can be recorded as delivered after expiry. The finalizer checks
   the recorded ID and digest before it removes any tenant objects. Copies
   already transferred follow the recipient's agreed handling process.

## 4. Container packaging and deployment

One multi-stage `Dockerfile` builds all three Go binaries and ships them on minimal
Debian slim (`debian:bookworm-slim` / `trixie-slim`) with `ca-certificates`, `tzdata`,
and the PDFium WebAssembly module embedded by the pinned `go-pdfium` dependency in the worker:

- Runs as non-root user `ductdelta` (UID `10001`, read-only root filesystem except `/tmp`).
- Binaries: `/usr/local/bin/ductdelta-server`, `/usr/local/bin/ductdelta-worker`,
  `/usr/local/bin/ductdelta-admin`.
- Release step runs `/usr/local/bin/ductdelta-admin migrate up` before rolling server and
  worker instances.
- **Pilot sizing:** 1× server (512 MB RAM, 1 shared vCPU) + 1× worker (1 GB RAM, 1 vCPU
  for PDFium page rendering) + managed PG 18 (1–2 GB RAM, 20 GB storage, PITR enabled).
- **Design-point sizing:** 3× server (1 GB RAM, 2 vCPU) + 2× worker (2 GB RAM, 2 vCPU)
  + managed PG 18 (8 GB RAM, 4 vCPU, 100 GB storage, `max_connections >= 250`).

## 5. Load-test specification (`loadtest/`, k6)

Run the [local disposable harness](../loadtest/README.md) before staging.
Repeat the design-point check on [isolated staging](../loadtest/staging.md)
before the pilot and before scaling past 10 tenants.

- **Seed command (`loadtest/run.sh full`):** creates 50 synthetic tenants, 2,000 users,
  750,000 synthetic manual pages with 1024-dim unit vectors, 25,000 fault codes, and
  10,000 historical jobs/fix records. `loadtest/run.sh concurrency` exercises the
  same traffic and connection budget with 50,000 pages. Record its corpus size
  with the results. The 750,000-page run measures design-point search. The local full profile uses 3 GiB of PostgreSQL shared buffers. Replays select 300 fresh watcher sessions while retaining earlier events. Record the actual allocation and fresh session count when comparing releases.
- **k6 scenarios (`loadtest/design_point.js`, 15 min sustained after 3 min ramp):**
  - `api_crud` (about 60% of paced iterations) loads jobs and assets, creates
    and updates jobs, and cancels some jobs.
  - `library_search` (about 25% of paced iterations) queries `GET /v1/library/search`
    with fault codes (`E33`), part numbers, and natural-language queries across
    small and large tenants.
    The HTTP route ranks eligible vectors exactly. A separate probe compares
    filtered HNSW results against an exact top-20 scan.
  - `step_latency` (about 15% of paced iterations) posts
    `POST /v1/sessions/{id}/events` and observes progress and the next card on a
    separate release server. Each loopback response takes 200 ms. Expect
    both the proposal and its tool-free evidence review to complete before
    the server publishes the synthetic observation. An escalation in its
    place fails the test even if the stream and the write both succeeded.
  - `sse_streams` opens 300 concurrent SSE connections across three release servers
    using `LISTEN`/`NOTIFY`.
- **Hard pass thresholds (from `03-quality.md`):**
  - `http_req_failed < 0.005` (0.5%)
  - `http_req_duration{scenario:api_crud}` `p(95) <= 300ms`
  - `http_req_duration{scenario:library_search}` `p(95) <= 800ms`
  - `sse_first_progress_ms` `p(95) <= 1500ms`
  - Zero cross-tenant leakage assertions failed.

## 6. Initial global OEM seed catalogue (`scripts/seed-catalogue.json`)

Seeded in M1/M3 via `ductdelta-admin seed-catalogue` (additive only; leads can also add
entries through `POST /v1/equipment-models`):

| Manufacturer | Family | `model_pattern` (anchored regex) | Kind |
|---|---|---|---|
| Carrier | `48TC` | `^48TC[A-Z0-9-]*$` | `rooftop` |
| Carrier | `50TC` | `^50TC[A-Z0-9-]*$` | `rooftop` |
| Carrier | `48LC / 50LC WeatherExpert` | `^(48\|50)LC[A-Z0-9-]*$` | `rooftop` |
| Carrier | `30RB / 30RC AquaSnap` | `^30R[BC][A-Z0-9-]*$` | `chiller` |
| Trane | `Voyager (YSC/TSC/WSC)` | `^[YTW]SC[0-9]{3}[A-Z0-9-]*$` | `rooftop` |
| Trane | `Precedent (YHC/THC/WHC)` | `^[YTW]HC[0-9]{3}[A-Z0-9-]*$` | `rooftop` |
| Trane | `IntelliPak` | `^(SXH\|SLH\|SEH\|SAH)[A-Z0-9-]*$` | `rooftop` |
| Lennox | `Energence / Landmark (LGH/LCH/KGA)` | `^(LGH\|LCH\|KGA\|KCA)[0-9]{3}[A-Z0-9-]*$` | `rooftop` |
| York | `Sunline / Predator (ZJ/ZF/ZR/ZH)` | `^Z[JFRH][0-9]{2,3}[A-Z0-9-]*$` | `rooftop` |
| Daikin | `Rebel (DPS)` | `^DPS[0-9]{3}[A-Z0-9-]*$` | `rooftop` |
| Daikin | `VRV IV / Emerion` | `^R[EQX][YQ][0-9]{2,3}[A-Z0-9-]*$` | `split` |
| Rheem / Ruud | `Renaissance (RGED/RLNL)` | `^(RGED\|RLNL\|RA14\|RP14)[A-Z0-9-]*$` | `rooftop` |
| Copeland | `Scroll / Discus Condensing` | `^(ZR\|ZP\|ZB\|ZS\|ZF\|3D\|4D\|6D)[A-Z0-9-]*$` | `refrigeration` |
| Hussmann | `Protocol / Merchandiser` | `^(D5\|E2\|RL\|C2\|M5)[A-Z0-9-]*$` | `refrigeration` |
