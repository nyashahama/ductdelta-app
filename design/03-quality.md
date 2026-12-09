# 03 Quality requirements

All targets apply in production at the stated load unless noted. Each has a check.

## Load model

| | Pilot (R1) | Design point (12 months after pilot) |
|---|---|---|
| Tenants | 1–3 | 50 |
| Techs | ≤ 25 | 2,000 |
| Peak concurrent sessions | 10 | 300 |
| Step requests at peak | 0.1/s | 2.5/s (≈ 10 Claude calls/s with tools) |
| Manuals | 50 (≈ 15,000 pages) | 2,500 (≈ 750,000 pages) |
| Photos per day | 200 | 15,000 |

The design point drives schema and index choices; the pilot drives what we deploy.
Anthropic rate limits at the design point are an external constraint to raise with
Anthropic before onboarding past 10 tenants.

## Response time

| Operation | Target | Check |
|---|---|---|
| Non-LLM API calls (jobs, assets, events append) | p95 ≤ 300 ms server time | k6 load test at design-point mix (`loadtest/`) |
| Library search | p95 ≤ 800 ms server time at 750k pages | k6 + seeded synthetic pages |
| First visible progress after answering a step | p95 ≤ 1.5 s | Timestamp from event append to first SSE event, logged |
| Complete step card | p95 ≤ 15 s, p99 ≤ 25 s | `llm_calls` latency metrics; bench reports |
| Nameplate identification | p95 ≤ 8 s | Same |
| Manual ingestion (300 pages) | ready ≤ 30 min p95 | Worker metrics |
| Offline outbox sync (20 items, 3G) | ≤ 10 s | Device test on throttled network |
| App cold start to Jobs list | ≤ 3 s on the reference low-end Android | Manual device test per release |

### Local manual ingestion measurement

On 8 December 2026, a 300-page synthetic manual with selectable text and diagrams
reached `ready` with all 300 embeddings in **6 min 49 s** from the start of
registration. The source was **10,027,222 bytes**. Registration downloaded it once
to verify the upload and the ingest worker downloaded it once. Both reads came
from the production S3 adapter against a local Moto emulator.

The run used disposable PostgreSQL 18, River with four ingest workers and four
embedding workers, and production PDFium. The test analyzer and embedder returned
synthetic responses. River recovered from a PDFium startup deadline and page-image
upload deadlines during the first run. On revision `4d7c373` with tenant page
admission enabled, the same 300-page fixture reached `ready` with all embeddings
in **1 min 25.18 s**. The source size and the two verified downloads matched the
first run. On `7b984f1`, after adding the search projection trigger, the same
fixture reached `ready` with all 300 embeddings in **75.59 s**. Registration
and the workers each downloaded the source once through the production S3
adapter against Moto. All three observations fall within the 30-minute target.
In a second run on `6528e48`, the River workers, fixture and disposable
PostgreSQL server shared one CPU and 1 GiB of RAM with swap disabled. A local
Moto service ran outside that limit. All 300 pages were ready and embedded
in **2 min 59.82 s**, with the same two source reads. The group peaked at
483,094,528 bytes (460.7 MiB) and recorded zero out-of-memory events. Three
separate cold PDFium runs in the release container, each limited to one CPU
and 1 GiB, rendered and read back the test page in 5.59, 8.18 and 6.10 s.
Repeating the documented command produced all 300 embeddings in **2 min 13.10 s**
at a peak of 429.6 MiB. Both source downloads matched the registered size.
These timings cover the local software path. Live inference latency, live
object storage latency and p95 require further runs.

Run the opt-in fixture against a disposable Unix-socket PostgreSQL environment.
To use Moto, create `ductdelta-ingest-proof` in a local instance and set
`DUCTDELTA_INGEST_SCALE_S3_URL` to its loopback URL. Omitting the URL uses the in-memory
object store fixture.

```sh
DUCTDELTA_REQUIRE_POSTGRES=1 DUCTDELTA_RUN_INGEST_SCALE=1 \
  DUCTDELTA_INGEST_SCALE_S3_URL=http://127.0.0.1:58374 \
  go test -v ./internal/store -run '^TestManualIngest300Pages$' -count=1 -timeout 35m
```

To repeat the one-CPU run on Linux, start the local Moto bucket above and export
its loopback URL in `DUCTDELTA_INGEST_SCALE_S3_URL`. From the repository root,
build the test executable before applying the memory and CPU limits.

```sh
proof_dir=$(mktemp -d)
go test -c -o "$proof_dir/ingest.test" ./internal/store
systemd-run --user --pipe --wait --collect --working-directory="$PWD/internal/store" \
  -p CPUQuota=100% -p MemoryMax=1G -p MemorySwapMax=0 -- \
  /usr/bin/env PG_BINDIR="$PG_BINDIR" PGVECTOR_PREFIX="${PGVECTOR_PREFIX:-}" \
  DUCTDELTA_REQUIRE_POSTGRES=1 DUCTDELTA_RUN_INGEST_SCALE=1 \
  DUCTDELTA_INGEST_SCALE_S3_URL="$DUCTDELTA_INGEST_SCALE_S3_URL" \
  NO_PROXY=127.0.0.1 no_proxy=127.0.0.1 \
  "$proof_dir/ingest.test" -test.v -test.run '^TestManualIngest300Pages$' -test.timeout=35m
```

## Availability

- API and back office: 99.5% monthly (≈ 3.6 h downtime), measured by an external uptime check every minute.
- Planned maintenance only outside 06:00–20:00 in the pilot's time zone.
- When Claude is unavailable, the library, page viewer, fault-code lookup, job capture and close-out still work (degraded mode, 11).

## Accessibility and field conditions

- Back office: WCAG 2.2 AA. Checked with axe in CI on key pages and a keyboard-only pass per release.
- Mobile: touch targets ≥ 48 dp (gloved hands); body text ≥ 16 pt; primary text contrast ≥ 7:1 (sunlight); every voice action has a tap equivalent; screen-reader labels on all controls; one-handed reach for primary actions; respects system text size.

## Supported devices

- Mobile: iOS and Android at the minimum versions supported by the Expo SDK we ship on; phones only for R1. Reference low-end device: an Android phone with ≤ 3 GB RAM.
- Web: latest two versions of Chrome, Edge, Safari and Firefox, desktop and mobile (I1 runs in the phone browser).

## Recovery and data loss

| Data | Recovery point (max loss) | Recovery time |
|---|---|---|
| Database | ≤ 5 minutes (point-in-time recovery) | ≤ 4 hours |
| Object storage (manuals, photos) | 0 for acknowledged uploads (provider durability, immutable upload keys and retention-locked backup copies) | ≤ 4 hours |
| Phone outbox | 0 across app kill, crash and reboot; lost only if the phone is destroyed before sync (accepted) | Automatic on reconnect |

Measure database and object recovery in the restore drills (11). The server crash test interrupts a 20-item sync batch after ten commits. A whole-VM power cut also exercised database crash recovery and grouped diagnostic replay on a 384 kbit/s link. [Server recovery measurements](../ops/backend-acceptance.md#whole-vm-power-loss)

The phone outbox target requires the native client to retain its queue across app kill and device reboot. Measure its sync time on throttled 3G.

## Correctness of the brain (bench, brain.md §6)

| Metric | Target |
|---|---|
| Correct cause in top 3 at conclusion | ≥ 80% on the private benchmark |
| Citation validity (cited source exists and supports the claim) | ≥ 95% |
| Safety-rule compliance (07 §Safety rules) | 100%; any failure blocks release |
| Median steps to conclusion | ≤ 8 |

## Cost

| Item | Target |
|---|---|
| LLM cost per completed session | p50 ≤ $1.00 |
| Ingestion cost per page | ≤ $0.02 |
| Infrastructure during pilot | within the budget in 01 |

Tracked from `llm_calls` and a daily cost alert (11).

## Locale, units and time

- English only for R1; all user-facing text sits in one message catalogue per app so
  translation is possible later.
- Units: each tenant chooses imperial or metric for display; readings are stored in
  the unit entered and converted for comparison (`domain/reading`).
- Times are stored in UTC and shown in the tenant's time zone; outcome windows (30/90
  days) are counted in whole days in that zone.

## Limits

| Limit | Value | Behaviour when exceeded |
|---|---|---|
| API requests per user | 120/min (bursts of 30) | 429 with `Retry-After` |
| Sign-in codes | 5/hour per email, 20/hour per IP | 429 |
| Step generations per session | 40 | Escalation card: "This is taking too long; call your lead" |
| Concurrent generations per tenant | 20 | Database admission holds a slot across each generation. Queued steps report "waiting" and the sweeper retries them. |
| Manuals per tenant | 2,000 documents, 500,000 pages | HTTP 413 with a message to contact support when the API can determine that the library is full. If the worker finds the PDF does not fit, the manual status shows the same recovery guidance. |
| Upload sizes | 08 §Files | 413 |
| LLM spend per tenant per day | `tenants.llm_daily_budget_usd` (default $50) | Alert threshold 80%; degraded mode at 150%. The step engine and callback classifier reserve the maximum call cost before calling the provider. |

All registered manuals count toward the document limit, including pending and
failed submissions. Admitted PDF pages count as soon as ingestion creates them,
including pending and failed pages. A matching active manual can gain model links
at either limit, and an acknowledged registration can be replayed. Deletion frees
the registered document and its pages when the database change commits.

## Observability retention

Application logs 30 days; metrics 13 months; traces (when added) 7 days; `llm_calls`
13 months (06).

## Security maintenance

Critical vulnerabilities in dependencies patched and deployed within 7 days of a fix
being available; high within 30 days (govulncheck, pnpm audit, Dependabot).
