# Local load test

The harness starts three HTTP instances on loopback and a disposable PostgreSQL
18 cluster on a private Unix socket. It mounts the normal authenticated job,
asset, search and diagnostic routes. The load binary uses a deterministic
200 ms model and deterministic 1,024-dimensional query embeddings. It calls
no provider and cannot target a deployed server.

## Run

Set `PG_BINDIR` when the default PostgreSQL is not version 18. Set
`PGVECTOR_PREFIX` when pgvector is installed outside the system extension
directory. Build the tested k6 binary with its SSE extension:

```sh
go run go.k6.io/xk6/cmd/xk6@v1.5.1 build v2.0.0 \
  --with github.com/phymbert/xk6-sse@v0.2.0 --output /tmp/ductdelta-k6
```

```sh
K6_BIN=/tmp/ductdelta-k6 just --justfile scripts/loadtest.just loadtest smoke
K6_BIN=/tmp/ductdelta-k6 just --justfile scripts/loadtest.just loadtest full
```

The full profile needs 20 GiB free on the run filesystem. It normally uses
`${XDG_STATE_HOME:-$HOME/.local/state}/ductdelta-load`. Use a shorter or larger
filesystem path with `DD_LOAD_PARENT`. Avoid a RAM-backed filesystem for the
full fixture. The script prints the run directory and removes its database and
synthetic credentials on exit. If the full seed succeeds and a later stage
fails, it keeps the stopped fixture so the next attempt can reuse the index.
It retains the raw metrics and server logs.
`DD_LOAD_KEEP_DB=1` retains the private fixture for a separate local inspection.
Pass `seed-only` as the second recipe argument to build and probe the dataset
without waiting for the sustained HTTP workload. Keep a stopped fixture, then
restart its probes and traffic without rebuilding its index. The resume
command applies any pending migrations to the same private cluster before
starting the release binary:

```sh
DD_LOAD_KEEP_DB=1 ./loadtest/run.sh full seed-only
K6_BIN=/tmp/ductdelta-k6 ./loadtest/run.sh full resume <run-directory>
```

For a long run, execute a committed copy of the runner from outside the
checkout and set `DD_LOAD_REPO_ROOT` to that checkout. The script copies the k6
scenario into the run directory and configures 20 connections per server
plus one notification connection. `traffic-start.txt` records when k6 begins
in UTC.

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
2.5 per second. SSE watchers use three servers. Samples POST an answer on one
instance and wait for progress and the next card on another. Foreign asset and
session requests must return 404. Every returned manual title must belong to
the requesting tenant.

The full thresholds are API p95 ≤ 300 ms, search p95 ≤ 800 ms, time from answer
submission to first visible SSE progress p95 ≤ 1.5 s, HTTP failures below
0.5%, zero tenant leakage and zero dropped arrival iterations. Compare the
terminal summary against `k6-summary.json`; `cardinality.csv` records actual row
counts and storage bytes. This local test isolates application and database
performance with synthetic providers. Staging and provider latency require
separate measurements. See the [local design-point results](results.md).
