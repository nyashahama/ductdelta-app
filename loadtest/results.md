# Local load evidence

## Smoke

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


## Exact fixture build and recovery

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
