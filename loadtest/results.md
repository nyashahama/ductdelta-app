# Local load evidence

## Current release at 750,000 pages

On 16 December 2026, the field and office build `29c2f35` passed all nine
thresholds on this workstation. Three servers and two workers used PostgreSQL
18.7 and pgvector 0.8.7 on a private Unix socket. The fixture contained
50 companies, 2,000 users, 2,500 manuals, 750,000 pages, 750,000 search
projections and 10,000 past repairs. Traffic rose for three minutes and held
for 15 minutes. A local provider supplied embeddings, observation questions
and evidence reviews. Staging, network ingress and live providers remain open.

| Measurement | Result | Target |
|---|---:|---:|
| Library search p95 | 365.80 ms | ≤ 800 ms |
| CRUD p95 | 10.36 ms | ≤ 300 ms |
| First cross-server SSE progress p95 | 29 ms | ≤ 1,500 ms |
| k6 checks | 51,057/51,057 | All pass |
| k6 thresholds | 9/9 | All pass |

All 4,005 timed searches and three preflight searches used hybrid ranking.
Search p99 was 425.43 ms. The separate approximate index probe measured
mean top-20 page ID overlap of 60.63% on 6,000 pages and 46.25% on 24,000
pages over eight topics each. The [HTTP search](README.md) ranks eligible
vectors by exact distance. Overlap on this synthetic corpus cannot establish
support for a field recommendation.

Of 49,581 requests, 40,549 contributed to the HTTP failure metric with
zero failures. The other 9,032 were stream checks. All 6,512 completed
watcher checks and 2,520 cross-server answer checks passed. There were no
detected tenant leaks or dropped arrivals. A worker processed the new
sign-in email job. All 300 watcher sessions opened. At shutdown k6 ended
231 iterations after its ten-second grace period.

Five-second samples during the sustained phase counted 298–302 active
streams, including concurrent answer checks. Of 180 samples, 177 recorded
at least 300 streams. The application role had 24–37 database connections.

The first index build stopped under memory pressure. A fresh seed configured
for two index workers, 1 GiB maintenance memory and 768 MiB shared buffers
finished indexing after 1 h 20 min 53 s. The measured run resumed the saved
fixture with the full 3 GiB of shared buffers. The processes shared a
5,920 MiB service limit during traffic. The k6 summary SHA-256 is
`9556393eb0c0da99b82b43b889bd033535728c344d45ff945f78d2f5c0c34125`.

```sh
(
  set -e
  export DD_LOAD_MAINTENANCE_MEM=1GB DD_LOAD_INDEX_WORKERS=2
  DD_LOAD_SHARED_BUFFERS=768MB DD_LOAD_KEEP_DB=1 ./loadtest/run.sh full seed-only
  printf 'Paste the directory printed by the seed run and press Enter.\n'
  read -r run_directory
  DD_LOAD_SHARED_BUFFERS=3GB K6_BIN=/tmp/ductdelta-k6 ./loadtest/run.sh full resume "$run_directory"
)
```

### 9 December 2026

On 9 December 2026, release `87bdcd8` served 50 tenants, 2,000 users, 2,500
manuals, 750,000 pages and 300 distinct watcher sessions. Three servers and two
workers ran against disposable PostgreSQL 18.7 and pgvector 0.8.7 on a private
Unix socket. The local provider supplied embeddings and diagnostic responses.

| Measurement | Result | Target |
|---|---:|---:|
| Library search p95 | 656.79 ms | ≤ 800 ms |
| CRUD p95 | 22.09 ms | ≤ 300 ms |
| First cross-server SSE progress p95 | 63.05 ms | ≤ 1,500 ms |
| k6 checks | 51,028/51,028 | All pass |
| k6 thresholds | 9/9 | All pass |

All 4,004 timed searches and three preflight requests used hybrid retrieval.
Search p99 was 1,074.73 ms. All 2,520 cross-server step measurements received
progress. Across 49,553 HTTP requests, k6 observed zero failures, tenant leaks
or dropped arrivals. A worker consumed a newly queued sign-in email.

Five-second samples counted 291–301 active streams in the sustained phase.
Of 180 samples, 175 had at least 300 streams. The three servers and two workers
used 35–37 runtime database connections. At the scheduled end, k6 closed
250 watcher iterations still open after the ten-second grace period.

The first index build used 5 GiB of maintenance memory and stopped under host
memory pressure. PostgreSQL recovered all 750,000 pages. The completed run built
a fresh fixture in its own service with 1 GiB of maintenance memory, one parallel
index worker and 3 GiB of shared buffers. The application and traffic settings
used the full profile. The previous pgvector 0.8.7 run measured 100.22 ms
search p95 on a different fixture. Both runs met the 800 ms target.

The k6 summary SHA-256 is
`d8578c91f76ac85c47158c66bc58ac4177fa0b123842a70888866f3b06b3c112`.
Dedicated staging and ingress measurements remain open.

```sh
DD_LOAD_MAINTENANCE_MEM=1GB DD_LOAD_INDEX_WORKERS=1 DD_LOAD_SHARED_BUFFERS=3GB \
  K6_BIN=/path/to/ductdelta-k6 just loadtest full
```

### Earlier release measurements

On 8 December 2026, three release servers and two release workers served the 18-minute design-point workload on PostgreSQL 18.6. The first three trials used pgvector 0.8.1. The migration-86 trial used PGDG pgvector 0.8.7 with the two-worker design-point queue limits. The retained corpus contained 50 tenants, 750,000 original 1,024-dimensional vectors and 750,000 search projections. The loopback provider supplied the query embeddings. The search ranked eligible pages by full-precision cosine distance and fused the results with full text.

| PostgreSQL shared buffers | Search p95 (target ≤ 800 ms) | Search p99 | CRUD p95 | First SSE progress p95 | Dropped arrivals | Completed checks | k6 thresholds |
|---|---:|---:|---:|---:|---:|---:|---:|
| 3 GiB | **445.30 ms** | 646.30 ms | 23.17 ms | 76.10 ms | 0 | 51,050/51,050 | 9/9 |
| 2 GiB, reused sessions | **831.48 ms** | 1,463.03 ms | 24.32 ms | 98.00 ms | 0 | 50,150/51,045 | 6/9 |
| 3 GiB default, fresh sessions | **222.58 ms** | 422.91 ms | 10.71 ms | 22.00 ms | 0 | 51,053/51,053 | 9/9 |
| 3 GiB, fresh sessions, pgvector 0.8.7 | **100.22 ms** | 113.41 ms | 3.15 ms | 10.00 ms | 0 | 51,059/51,059 | 9/9 |

On the first 3 GiB run from `7b984f1`, k6 paced 4,005 searches and all 300 watcher sessions connected. The servers counted 4,008 hybrid rankings, including three preflight searches, and zero text-only fallbacks. There were zero HTTP failures and zero tenant leaks. Across 180 five-second observations in the sustained phase, eight showed 299 open streams, 79 showed 300 and 93 showed 301. The additional connection can belong to the concurrent step scenario. The five processes used 30–34 runtime database connections. The sign-in endpoint returned 202 and a worker completed the new email job.

The 2 GiB run used the same server, worker and k6 scenario checksums. All 4,004 timed searches returned tenant-scoped evidence using hybrid retrieval, and all 300 watchers connected. The run also exposed a replay defect. All 300 reused sessions reached the production 40-step limit and received an escalation card. The next 595 answers returned HTTP 409. These account for the 895 failed cross-server step checks and the 1.47% unexpected HTTP response rate. The workload changed as sessions reached the cap, so this pair cannot isolate the effect of the buffer allocation. The replay now selects unused first cards for the same technician and asset. On the retained database it preserved all 300 old event histories and prepared 300 fresh cards. Retrying selected the same sessions.

On `5a994c4`, a second 3 GiB run used the full profile’s default settings and started from 300 fresh first cards. The original 300 histories remained in the database. The server, worker and k6 scenario checksums matched the previous two runs. All 4,005 timed searches and the three preflights used hybrid retrieval. All 300 watchers connected and all 2,519 cross-instance step samples passed. There were zero HTTP failures, tenant leaks and dropped arrivals. Of 180 sustained-phase observations, 175 recorded 300 or 301 open streams, three recorded 299 and two recorded 298. PostgreSQL reported 28–33 runtime connections. The release sign-in request returned 202 and a worker completed the new email job.

On `103418a`, traffic started at 20:31:50 UTC with 50 tenants, 2,000 users, 750,000 pages and 750,000 projections. The 300 watchers used fresh first cards. The three servers recorded 4,005 timed hybrid searches and three hybrid preflights. All 2,520 cross-server first-progress samples passed. k6 reported zero HTTP failures, tenant leaks and dropped arrivals. The independent sampler counted 294–301 open streams, with at least 300 in 179 of 180 five-second sustained-phase observations. PostgreSQL reported 23–30 runtime connections. The sign-in request returned 202 and a worker completed the new email job. The private harness directory `ductdelta-load-qt4MPc` contains the raw k6 summary (SHA-256 `851bf001666fd1f164a6bde82f8034ad5eaa31db1f358a325e8fc0b5308afff4`), per-server search counts, samples and binary hashes.

A workstation shutdown interrupted the first 0.8.7 attempt at 8 min 35 s. The next preflight correctly rejected the expired fixture login before timing began. The replay now renews the exact synthetic technician credentials inside its disposable database. It rejects revoked credentials. The completed run retained the old session histories and used the same server, worker and scenario checksums as the interrupted run.

The query scored 30 candidate pages in full precision to establish a tighter cutoff. Under full-size traffic the previous uniform cutoff and 2 GiB of shared buffers measured 2,110.67 ms p95. On the same 24,000-page tenant, the tighter cutoff reduced PostgreSQL buffer accesses from 24,593 to 13,793 in a query plan. Both releases rank surviving pages by their original embeddings. [Ranking and error bounds](../design/brain.md#exact-cosine-ranking-at-the-design-point)

Reproduce the current default with `K6_BIN=/tmp/ductdelta-release-k6 ./loadtest/run.sh full`. The sustained replay measurements used `full resume` on their retained corpora. For 0.8.7, select that native extension through `PGVECTOR_PREFIX` when it is installed outside PostgreSQL’s default extension directory. The private harness state directory `ductdelta-load-eUbfTF` contains the numeric results, release binary checksums and independent samples in `geometric-7b984f1-3gb`, `geometric-7b984f1-2gb` and `fresh-5a994c4-3gb`. The trials ran sequentially on a shared workstation. The dedicated staging workload and live-provider checks remain open. [Staging procedure](staging.md)

## Release-binary smoke

Three release servers and two release workers ran the 400-page smoke fixture
on PostgreSQL 18.6 through a private Unix socket. The release identity
handlers accepted a seeded random bearer token and rejected an unknown
token on each server. A vector-only query returned results on every server.
The sign-in endpoint returned HTTP 202 and a release worker completed the
new River email job. The scenario posted an answer on one server and
checked progress and the next provider card on another.

| Metric | Fresh fixture | Fixture restored into a separate local cluster |
|---|---:|---:|
| CRUD p95 | 3.92 ms | 3.48 ms |
| Library search p95 | 9.06 ms | 9.54 ms |
| First SSE progress p95 | 6.80 ms | 7.80 ms |
| Distinct watchers | 12 | 12 |
| HTTP failures, tenant leaks, dropped arrivals | 0 | 0 |

The restored fixture preserved the original row counts and the HNSW index.
Both runs passed every k6 threshold. On `a37fa09`, the same smoke workload
passed 197/197 checks. CRUD, search and first progress measured 4.73,
14.01 and 8 ms p95, respectively. All 12 watchers connected, with zero HTTP
failures, tenant leaks or dropped arrivals. On `c431260`, all 192 smoke checks passed. CRUD measured 15.39 ms p95,
search 26.27 ms and first progress 27 ms. Both runs used local provider substitutes.

## Full fixture on release servers

On 8 December 2026, three `cmd/server` processes and two `cmd/worker` processes built from `1ef2cf4` ran the 750,000-page design-point workload against disposable PostgreSQL 18.6 and pgvector 0.8.1. The server used the runtime role, the production HTTP handlers and a loopback substitute for inference and embeddings. Seeding took 3 min 14 s. The native HNSW index and fixture were ready after 19 min 5 s. The database occupied 11,053,471,423 bytes, including 6,144,008,192 bytes of HNSW.

| Baseline measurement | Result | Gate |
|---|---:|---:|
| CRUD p95 | 25.43 ms | ≤ 300 ms |
| Library search p95 | **1,673.83 ms** | ≤ 800 ms |
| Library search p99 | 3,487.26 ms | Recorded |
| First cross-server progress p95 | 73.10 ms | ≤ 1,500 ms |
| Scheduled arrivals dropped | **16** | 0 |
| Passed checks | 51,003 of 51,003 | 100% |
| Unexpected HTTP errors and tenant leaks | 0 | 0 |

k6 exited 99. All 300 watchers connected. Independent five-second samples from the three servers showed at least 300 open streams in 172 of the 180 sustained-phase observations. The other eight showed 296–299. There were 28–68 runtime database connections during this interval. The release sign-in endpoint returned 202 and a worker completed its queued email. The original measurements are under `ductdelta-load-eUbfTF/baseline-1ef2cf4` in the local harness state directory. [Staging workload](staging.md)

The same release binaries and workload ran again on the retained corpus with PostgreSQL `shared_buffers=2GB`. The first run used 128 MB. The server, worker and k6 scenario checksums matched across runs. Across 3,998 searches, p95 was 1,954.54 ms and p99 was 4,137.36 ms. Six arrivals dropped. CRUD was 26.42 ms p95 and first progress was 81 ms p95. All 51,018 completed checks passed, the HTTP error rate was zero and tenant leakage was zero. There were 300 distinct watchers and 172 of 180 sustained-phase observations had at least 300 open streams. Seven of nine thresholds passed. The two trials used a shared development workstation. The second trial establishes that changing the buffer allocation alone did not meet the gates in this workload. Its measurements are in `ductdelta-load-eUbfTF/buffers-2gb-eed39fe`.

A separate comparison ran the generated ranking statement at four arrivals per second across the same 50 tenants. It compared the original external vector storage with an inline copy. The ordered page IDs and exact scores matched for all 400 paired searches. SQL p95 went from 2,267 ms to 2,456 ms with the inline copy. Heap and TOAST block reads grew from 4.84 million to 11.48 million. The original release storage format remains in use.

The first release with search projections (`5b6839d`) ranked all survivors of a uniform half-precision cutoff using the original embeddings. On the same corpus with 2 GiB of shared buffers, its 3,998 searches measured 2,110.67 ms p95 and 4,027.92 ms p99. CRUD measured 31.32 ms p95 and first progress 97 ms p95. k6 recorded 12 dropped arrivals, 300 distinct watchers and 51,001 of 51,001 completed checks passing. It reported zero HTTP failures and tenant leaks. Seven of nine thresholds passed. In 90 one-second samples of active ranking statements, 203 backend observations waited for a data-file read, 176 were runnable, and six waited for a buffer mapping lock. Raw results are in `ductdelta-load-eUbfTF/uniform-5b6839d`.

### Ranking checks on the retained corpus

At four arrivals per second across all 50 tenants, two small representations each reproduced all 200 ordered results and their float64 fusion scores. The canonical SQL statement took 3,919 ms p95 from scheduled arrival in that comparison. A 128-coordinate bound took 561 ms and a full 1,024-coordinate half-precision bound took 1,225 ms. A subsequent comparison measured 3,028 ms for the prefix and 4,054 ms for the canonical query. These short measurements varied on the shared workstation.

The half-precision representation also matched stock pgvector on all 17 independent cases covering diffuse data, clusters, rank-30 ties, missing projections, zero vectors and out-of-band norms. On 211 eligible diffuse vectors it retained 40 for full-precision evaluation. The prefix retained all 211. The release uses the half-precision bound and performs the final ordering on the original vectors. The private harness directory `search-investigation` contains the SQL, the paired measurements and the independent case results. [Ranking contract and error bounds](../design/brain.md#exact-cosine-ranking-at-the-design-point)

The owner backfilled all 750,000 projections in 94.71 seconds on the retained synthetic database. The projection table and its primary key occupied 2,085,904,384 bytes. Removing one projection reproduced an older fixture awaiting backfill. The old resume command left 749,999. The updated resume command restored the missing row before starting the servers.

## Sustained release concurrency

On 2026-12-08 the `504edc9` release sources ran three servers and two workers
on one workstation with PostgreSQL 18.6 and loopback provider substitutes.
After indexing, the database occupied 773,691,071 bytes. Its 50 tenants had
2,000 users, 2,500 manuals, 50,000 vector pages, 25,000 fault codes, 10,000
historical fixes and 300 watcher sessions. The full search design point is
750,000 pages.

k6 started at 11:28:41 UTC, ramped for three minutes and held the target rate
for fifteen. All nine thresholds passed. Of 51,049 checks, zero failed.

| Measurement | Result |
|---|---:|
| CRUD p95 | 3.16 ms |
| Search p95 | 23.28 ms |
| First cross-instance SSE progress p95 | 7 ms across 2,519 samples |
| Distinct watchers connected | 300 |
| Unexpected HTTP failures, tenant leaks, dropped arrivals | 0 |

Separate reads of the three servers' `ductdelta_sse_streams_active` gauges
every five seconds recorded 180 observations during the sustained phase. The
first showed 297 streams, and every subsequent sample showed 300 or 301.
The extra connection comes from the concurrent step scenario. PostgreSQL
reported between 24 and 31 runtime connections across the five processes.
Sampled figures include the interval when other local regression tests ran.
At shutdown k6 reported 237 in-flight iterations interrupted at the end of its
grace period. The local fixture was removed after the run.

Reproduce with `K6_BIN=/tmp/ductdelta-release-k6 ./loadtest/run.sh concurrency`.
The measured run is preserved in the harness state directory under
`ductdelta-load-ZUBb9x`. It contains
`k6-summary.json`, `cardinality.csv`, `queue-proof.txt` and the
`stream-occupancy.csv` recorded by the independent sampler.

## Earlier full design-point traffic

The two runs used the same synthetic library corpus, frozen k6 workload and
three loopback HTTP instances of the earlier `loadtest serve` binary. Each instance used up to 20 PostgreSQL
connections and one notification connection. PostgreSQL 18.6 and pgvector
0.8.1 ran on one host through a private Unix socket. k6 2.0.0 used
`github.com/phymbert/xk6-sse` 0.2.0. The workload ramped for three minutes and
held full traffic for 15 minutes. The local model returns a deterministic
card after 200 ms.

The fixture contained 50 tenants, 2,000 users, 2,500 manuals, 750,000 vector
pages, 25,000 fault codes, 10,000 historical jobs and 10,000 fix records, and
300 open watcher sessions. Small and large tenant libraries held 6,000 and
24,000 pages. COPY finished in 5m38s. The fixture and HNSW build finished in
26m31s, with 11,052,996,287 database bytes before traffic, including
6,144,008,192 bytes for HNSW. Allow 20 GiB of free space for the fixture,
index build and WAL.

Baseline traffic started at 2026-12-08 01:43:12 UTC. The candidate started at
02:05:02 UTC after applying the current migrations to the retained fixture.
Jobs and diagnostic events created by baseline traffic were present during
the candidate run. The library corpus and scenario stayed fixed. The
scenario SHA-256 was
`e68388184e169de0302384a52cf52c42558f8aff4c57e554e66efea59dedd378`.

## HTTP and SSE gates

| Metric | Gate | Baseline | One-time query parsing |
|---|---:|---:|---:|
| CRUD p95 | ≤ 300 ms | 30.34 ms | 7.18 ms |
| Library search p95 | ≤ 800 ms | 19,660.48 ms | 441.00 ms |
| First SSE progress p95 | ≤ 1,500 ms | 76 ms | 22 ms |
| HTTP failures | < 0.5% | 0% | 0% |
| Cross-tenant leakage | 0 | 0 | 0 |
| Dropped arrival iterations | 0 | 176 | 0 |
| Passing checks | 100% | 50,692/50,692 | 51,048/51,048 |
| SSE watcher openings | ≥ 300 | 6,737 | 6,742 |
| SSE cards observed | > 0 | 39,818 | 96,437 |
| HTTP requests | | 49,383 | 49,563 |

The baseline failed the search p95 and dropped-arrival gates with exit
code 99. The candidate passed all nine gates with exit code 0. Both
runs reached 300 concurrent SSE watchers. Watcher openings count reconnects.
Card counts include replayed deliveries from the retained sessions. k6
reported 230 baseline and 231 candidate iterations interrupted after the
arrival period while SSE watchers finished. Both runs completed their
scheduled workload windows.

## Search plans and recall

We ran the generated RRF statement with `EXPLAIN (ANALYZE, BUFFERS, SETTINGS)`
as the application role under tenant RLS and the requested equipment model.
A representative baseline generic prepared plan used tenant/document indexes
to find the scoped pages. It converted the bound 1,024-value text to a vector
for each candidate page. The candidate materializes the converted inputs
once and ranks eligible vectors by exact distance and page ID before the RRF
cutoff. The plan timings come from serial queries on the reused
fixture. Cache state was not fixed across samples.

| Scope | Baseline generic plan, representative query | Candidate generic plans, four terms |
|---|---:|---:|
| 6,000 pages | 3,172 ms | 31–42 ms |
| 24,000 pages | 8,213 ms | 155–170 ms |

A separate experiment forced the global HNSW index to rank 20 vectors in
each of eight topic queries per scope. It compared `relaxed_order` against
`strict_order` with `ef_search=160`, `max_scan_tuples=40000` and
`scan_mem_multiplier=2`. Exact-ID overlap uses exact cosine ranking with
page ID as the tiebreaker. Topical precision counts pages containing the
seeded topic phrase.

| Scope | Mean exact-ID overlap, relaxed HNSW | Mean exact-ID overlap, tuned HNSW | Topical precision, both HNSW modes and exact |
|---|---:|---:|---:|
| 6,000 pages | 58.75% | 41.25% | 100% |
| 24,000 pages | 44.38% | 20.63% | 100% |

The approximate runs agreed on the seeded topic and disagreed on which pages
within that topic ranked first. For the 6,000-page scope, one full RRF
probe forced to the tuned global HNSW index took 2.43 s and read 45,938
blocks from outside PostgreSQL shared buffers. The production plan can
use tenant/document indexes to rank every eligible vector and keep the
page-ID order stable. These are synthetic relevance labels. The
experiment leaves relevance on technician queries and production manuals
unmeasured. The HTTP timings use local synthetic embedding and model
responses. They measure application and database performance on the
design-point fixture.

After the storage-pressure migration, an additional 400-page smoke run passed all local gates. It measured 9.07 ms CRUD p95, 9.69 ms search p95 and 16 ms first progress p95, with zero HTTP failures or tenant leaks. An earlier smoke on `dd24517` passed with CRUD at 10.97 ms p95, search at 13.64 ms p95 and first progress at 24.60 ms p95. After migrations 83 and 84, the 400-page smoke on `f3ad49b` passed all nine thresholds and 195/195 checks. CRUD measured 11.24 ms p95, search 16.56 ms p95, and first progress 16.80 ms p95, with zero dropped arrivals, HTTP failures or tenant leaks. Those measurements used the earlier HTTP harness and checkout. Building a new full corpus requires 20 GiB of available storage. The three-server release workload is recorded above.

## Reproduce

Build the k6 SSE binary and run `./loadtest/run.sh full` using the setup in
the [harness guide](README.md). With a retained fixture, run
`./loadtest/run.sh full resume <run-directory>`. The harness records
`k6-summary.json`, `cardinality.csv`, `recall.json` and the frozen scenario.

## Initial smoke

The PostgreSQL 18 socket-only fixture ran with three local server instances,
k6 v2.0.0, and xk6-sse v0.2.0. The 12-second smoke used 4 tenants, 24 users,
20 manuals, 400 vector pages, 80 fault codes, 40 historical jobs and fixes, and
12 SSE watcher VUs. It exercised create, update and cancel, scoped job and asset
reads, exact and natural-language search, and cross-instance delivery.

```sh
PG_BINDIR=/usr/lib/postgresql/18/bin \
PGVECTOR_PREFIX=/tmp/ductdelta-m1-pgvector \
K6_BIN=/tmp/ductdelta-k6/k6 ./loadtest/run.sh smoke
```

| Observation | Result |
|---|---:|
| API p95 | 61.23 ms |
| Search p95 | 146.57 ms |
| First SSE progress p95 | 101.40 ms |
| HTTP requests | 188 |
| Passed checks | 200 |
| HTTP failure rate | 0% |
| Cross-tenant leaks | 0 |
| Dropped arrival iterations | 0 |
| Timed step samples | 13 |
| SSE cards observed by watchers and samples | 38 |

All thresholds passed. The smoke overlapped full-fixture seeding on the same
host. In eight direct HNSW queries per scope, recall@20 was 100% against the
exact vector result for both the 40-page and 160-page tenant. The slowest HNSW
probes were 5.97 ms and 20.92 ms respectively. These direct probes measure
vector recall separately from the end-to-end search timing.

The local artifact directory is `ductdelta-load-uvWQCD` under the harness
state directory.

Staging and live-provider verification remain open.


## Earlier fixture build and recovery

A first full local attempt counted 50 tenants, 2,000 users, 2,500 manuals,
750,000 vector pages, 25,000 fault codes, 10,000 closed jobs, 10,000 fixes, and
300 watcher sessions. The database occupied 4,909,020,863 bytes before HNSW.
Seeding took 5 minutes 26 seconds. HNSW completed after 29 minutes 10 seconds
total. The data directory reached about 12 GiB including WAL.

The shell script was edited while Bash was reading that first attempt. It
stopped with exit 127 before probe or traffic and disposed of the fixture.
The resumable runner uses a committed copy of the script and preserves a
fully seeded cluster if a later stage fails. A subsequent smoke seeded a
private cluster, stopped it, then resumed probes and k6 from the same dataset
with 20 connections per instance. Its p95 was 96.47 ms for API, 212.77 ms for
search, and 196.40 ms for first SSE progress. All thresholds passed with zero
HTTP failures or tenant leaks.
