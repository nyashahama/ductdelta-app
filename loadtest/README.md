# Release load test

The local harness starts three `ductdelta-server` and two `ductdelta-worker`
processes against a disposable PostgreSQL 18 cluster on a private Unix socket.
It discards inherited PostgreSQL connection settings before creating the fixture.
It uses the normal bearer authentication, tenant policies, River queues,
provider adapters, and cross-instance SSE. A loopback HTTP substitute returns
deterministic embeddings. Each answered step makes two simulated streaming
requests. The first returns an observation question and the second returns
the evidence verdict for that question. Each takes 200 ms. This exercises
the real publication path without measuring live model quality or latency.

## Run locally

Set `PG_BINDIR` when the default PostgreSQL is not version 18. Set
`PGVECTOR_PREFIX` when pgvector is installed outside the system extension
directory. Build the tested k6 binary with its SSE extension.

```sh
go run go.k6.io/xk6/cmd/xk6@v1.5.1 build v2.0.0 \
  --with github.com/phymbert/xk6-sse@v0.2.0 --output /tmp/ductdelta-k6
```

```sh
K6_BIN=/tmp/ductdelta-k6 just --justfile scripts/loadtest.just loadtest smoke
K6_BIN=/tmp/ductdelta-k6 just --justfile scripts/loadtest.just loadtest full
```

The full profile needs 20 GiB free on the run filesystem. It sets `shared_buffers=3GB`, the allocation that passed the 750,000-page release workload. Set `DD_LOAD_SHARED_BUFFERS` to measure a different allocation. The smaller profiles use 128 MB. It normally uses
`${XDG_STATE_HOME:-$HOME/.local/state}/ductdelta-load`. Use a shorter or larger
filesystem path with `DD_LOAD_PARENT`. Avoid a RAM-backed filesystem for the
full fixture. The script prints the run directory and removes its database and
synthetic credentials on exit. If the full seed succeeds and a later stage
fails, it keeps the stopped fixture so the next attempt can reuse the index.
It retains the raw metrics and server logs. After k6 finishes, `search-modes.txt` records how many completed rankings on each server used a query embedding or full text alone. The scenario runs one vector-only preflight per server before the timed searches. [Release measurements](results.md#current-release-at-750000-pages)
`DD_LOAD_KEEP_DB=1` retains the private fixture for a separate local inspection.
Pass `seed-only` as the second recipe argument to build and probe the dataset
without waiting for the sustained HTTP workload. Keep a stopped fixture, then
restart its probes and traffic without rebuilding its index. The resume
command applies pending migrations to the private cluster and backfills eligible search projections on pgvector 0.8.1 or 0.8.7 before it starts the release binaries. Resume resets the seeded bearer deadlines for each active synthetic technician after matching the recorded token and tenant. A revoked or missing credential stops the replay. Each watcher starts from an unanswered first card. If a previous run advanced a watcher, the harness selects an unused session for that technician and asset or creates one. Previous events remain in the database. `cardinality.csv` records fresh sessions, total open sessions, page projections and the buffer allocation in bytes.

```sh
DD_LOAD_KEEP_DB=1 ./loadtest/run.sh full seed-only
K6_BIN=/tmp/ductdelta-k6 ./loadtest/run.sh full resume <run-directory>
```

For a long run, execute a committed copy of the runner from outside the
checkout and set `DD_LOAD_REPO_ROOT` to that checkout. The script copies the k6
scenario into the run directory and configures 20 connections per server plus
one notification connection. Each of the two workers uses the design-point queue settings and 15 database connections. `DD_LOAD_PORT`
sets the first of nine consecutive loopback ports. `traffic-start.txt`
records when k6 begins in UTC. `queue-proof.txt` records the synthetic email
job consumed by a worker before k6 starts.

For a sustained concurrency check on a smaller disk, run
`K6_BIN=/tmp/ductdelta-k6 ./loadtest/run.sh concurrency`. It keeps the full
18-minute traffic schedule, 50 tenants, 2,000 users, 2,500 documents, 25,000
fault codes, 10,000 fixes and 300 watcher sessions. Each document has 20 pages,
for 50,000 pages total. The `full` run uses 750,000 pages for the search target.
k6 checks the page count recorded from PostgreSQL before sending traffic.

## Fixture and traffic

| Profile | Tenants | Users | Manuals | Vector pages | Fault codes | Historical jobs and fixes | SSE watcher VUs |
|---|---:|---:|---:|---:|---:|---:|---:|
| Smoke | 4 | 24 | 20 | 400 | 80 | 40 | 12 |
| Full | 50 | 2,000 | 2,500 | 750,000 | 25,000 | 10,000 | 300 |

Small tenants have 6,000 pages and large tenants have 24,000 pages in the full
fixture. Corpus vectors use eight semantic clusters and deterministic
per-page noise. The seed builds the real pgvector HNSW index after COPY. It
measures top-20 recall and latency for eight topics against exact vector scans
under a small tenant and a large tenant. The recall probe verifies its query
plan uses HNSW and saves the observations to `recall.json`. The HTTP route
ranks eligible vectors exactly under tenant RLS and the requested model
filter. Recorded exact-ID overlap can differ when several synthetic pages
describe the same topic.

The full workload ramps for three minutes and runs for 15 minutes at peak. It
mixes authenticated job and asset reads, job create/update/cancel, exact
fault-code and part search, natural-language search, and diagnostic answers at
2.5 per second. SSE watchers use three servers. Before traffic, k6 checks bearer acceptance,
unknown-token rejection, and vector-only search on each instance. Samples
POST an answer on one instance and wait for progress and the substitute's
card on another. Foreign asset and
session requests must return 404. Every returned manual title must belong to
the requesting tenant.

The full thresholds are API p95 ≤ 300 ms, search p95 ≤ 800 ms, time from answer
submission to first visible SSE progress p95 ≤ 1.5 s, HTTP failures below
0.5%, zero tenant leakage and zero dropped arrival iterations. Compare the
terminal summary against `k6-summary.json`; `cardinality.csv` records actual row
counts and storage bytes. See the [local measurements](results.md) and the
[staging replay procedure](staging.md).
