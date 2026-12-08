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

The fixture and process boundaries are local. The smoke does not establish
the staging or live-provider service-level targets.
