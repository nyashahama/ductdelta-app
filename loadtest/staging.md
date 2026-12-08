# Staging design-point replay

Use a private staging deployment reserved for this run, with the release
server and worker image, dedicated PostgreSQL 18 with pgvector, three server
instances and two workers. Restrict the database, processes, and test
credentials to the authorized staging operators. Use the
[design-point connection budget](../design/18-runtime.md#pool-sizing).

## Prepare the synthetic database

From the release commit, export the fixture from the disposable Unix-socket
harness. Keep the dump and bearer-token file together on private storage.
The tokens can expire four hours after seeding. Allow time for the seed,
transfer, restore and replay.

```sh
./loadtest/run.sh full export
```

The printed run directory contains `fixture.dump`, `fixture.json`,
`design_point.js` and `cardinality.csv`. Transfer those files through the
staging operator's approved private channel. The dump excludes the vector
extension definition and preserves table grants and tenant policies.

Provision an empty dedicated database with the same role names
(`ductdelta_owner` owns the database, `ductdelta_app` is a non-owner login
with `NOBYPASSRLS`). A provisioning administrator installs pgvector in
`public`. Use a PostgreSQL 18 client and the staging owner connection to
restore into that empty database. Use the archive from the same release
commit as the deployed executables.

```sh
pg_restore --exit-on-error --no-owner --dbname="$DATABASE_OWNER_URL" "$fixture_dir/fixture.dump"
psql -X --set=ON_ERROR_STOP=1 "$DATABASE_OWNER_URL" -c \
  'ANALYZE public.pages, public.page_search_vectors, public.fault_codes, public.documents, public.document_models, public.jobs, public.fix_records'
```

Check the restored page and search-projection counts against `cardinality.csv`.
Before traffic, `SELECT count(*) FROM sessions WHERE status='active' AND next_seq=3 AND pending_step_for_seq IS NULL` must return 300 for this fixture.
Record `SHOW shared_buffers` on the staging database. Keep the fixture’s
cardinality file beside `fixture.json` for the k6 preflight. Restart from a
fresh synthetic archive if the data or token lifetime falls outside the
intended test window. Restore a fresh copy of the exported archive for each
staging run. Reusing advanced watcher sessions can reach the 40-step cap
partway through the workload.

## Start the release processes

Use the staging runtime connection as `ductdelta_app` for all five
processes. Apply the normal private metrics and startup settings. Use a
new random `AUTH_CODE_SECRET` shared by these processes and kept in the
staging secret manager.

Build the substitute from the same checkout with
`go build -trimpath -o ./ductdelta-loadtest ./loadtest`. In each application
network namespace, start
`./ductdelta-loadtest providers -listen 127.0.0.1:18394` and set
`SYNTHETIC_PROVIDER_ORIGIN=http://127.0.0.1:18394` on the release processes
there. Set `DB_MAX_CONNS=20` on each server. On both workers set
`DB_MAX_CONNS=15` and `WORKER_PROFILE=design-point`. Leave
the live provider credentials unset. For this synthetic run use
`EMAIL_PROVIDER=log`, `BASE_URL=http://127.0.0.1:8080` and `LOG_LEVEL=warn`
on the workers so that the email step completes without sending mail or
recording codes.

Connect the k6 host's three loopback ports to three distinct staging server
instances through private per-instance forwards. A runner on the same
private host can connect to the three loopback listeners directly. Record
the instance identities, release image digest and PostgreSQL version with the
results. This path measures the release server, worker and staging database
with substitute inference. Ingress and live-provider performance have
separate verification.

## Preflight and run

Check that `/readyz` responds on each target. Before k6, POST a sign-in request
to one release server and confirm a new `send_email` job completes in River.
Capture the highest River job ID before posting and compare it with the
completed job ID so an earlier run cannot satisfy this check.

```sh
psql -X "$DATABASE_OWNER_URL" -c 'SELECT coalesce(max(id),0) FROM river.river_job'
curl --noproxy 127.0.0.1 -sS -o /dev/null -w '%{http_code}\n' \
  -H 'Content-Type: application/json' --data '{"email":"load-000-000@example.test"}' \
  http://127.0.0.1:18391/v1/auth/email/start
psql -X "$DATABASE_OWNER_URL" -c "SELECT id, state FROM river.river_job WHERE kind='send_email' ORDER BY id DESC LIMIT 1"
```

Expect `202` and a job with a higher ID and state `completed`. Run the frozen
scenario with a k6 SSE binary from the [harness guide](README.md).

```sh
umask 077
mkdir -p "$results_dir"
K6_NO_USAGE_REPORT=true K6_AUTO_EXTENSION_RESOLUTION=false NO_PROXY=127.0.0.1 no_proxy=127.0.0.1 \
  FIXTURE_FILE="$fixture_dir/fixture.json" LOAD_PROFILE=full \
  BASE_URLS=http://127.0.0.1:18391,http://127.0.0.1:18392,http://127.0.0.1:18393 \
  ARTIFACT_DIR="$results_dir" k6 run "$fixture_dir/design_point.js"
```

A pass requires k6 exit code zero, all 300 watcher VUs opening an authenticated
stream, cross-instance progress and cards, and the latency and isolation
gates in the [runtime contract](../design/18-runtime.md#5-load-test-specification-loadtest-k6).
Use the three servers' `ductdelta_sse_streams_active` gauges to confirm
concurrency during the sustained stage. Record each server’s
`ductdelta_library_searches_total` before and after the run. The increase by
`mode` shows how many rankings used hybrid search and how many used text alone.
The scenario setup issues one vector-only preflight request per server. Save
those counts alongside `k6-summary.json` and the database, queue and process
observations. Remove the disposable staging database and private fixture files
after review.
