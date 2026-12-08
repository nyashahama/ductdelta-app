#!/usr/bin/env bash
set -euo pipefail

profile="${1:-smoke}"
mode="${2:-run}"
resume="${3:-}"
if [[ "$profile" != smoke && "$profile" != full ]] || [[ "$mode" != run && "$mode" != seed-only && "$mode" != resume ]]; then
  echo "Usage: loadtest/run.sh smoke|full [run|seed-only|resume <run-directory>]" >&2
  exit 2
fi
root="${DD_LOAD_REPO_ROOT:-$(cd "$(dirname "$0")/.." && pwd)}"
cd "$root"
bindir="${PG_BINDIR:-$(pg_config --bindir)}"
postgres_version="$("$bindir/postgres" --version)"
if [[ "$postgres_version" != "postgres (PostgreSQL) 18."* ]]; then
  echo "PostgreSQL 18 binaries required. Set PG_BINDIR." >&2
  exit 2
fi
parent="${DD_LOAD_PARENT:-${XDG_STATE_HOME:-$HOME/.local/state}/ductdelta-load}"
mkdir -p "$parent"
parent="$(cd "$parent" && pwd -P)"
if [[ "$mode" != seed-only ]]; then
  if ! command -v "${K6_BIN:-k6}" >/dev/null ||
     ! "${K6_BIN:-k6}" version | rg -Fq 'k6/x/sse'; then
    echo "A k6 binary with the built-in SSE extension is required." >&2
    exit 2
  fi
fi
export K6_NO_USAGE_REPORT=true K6_AUTO_EXTENSION_RESOLUTION=false
if [[ "$profile" == full && "$mode" != resume ]]; then
  free_kib="$(df -Pk "$parent" | awk 'END{print $4}')"
  if (( free_kib < 20 * 1024 * 1024 )); then
    echo "Full profile requires at least 20 GiB free on the run filesystem." >&2
    exit 2
  fi
fi
if [[ "$mode" == resume ]]; then
  run="$(cd "$resume" && pwd -P)"
  if [[ "$(dirname "$run")" != "$parent" || "$(basename "$run")" != ductdelta-load-* ||
        ! -f "$run/fixture.json" || ! -f "$run/design_point.js" || ! -f "$run/profile" ||
        "$(cat "$run/profile")" != "$profile" || ! -d "$run/data" ]]; then
    echo "Resume requires a seeded, stopped local fixture with the requested profile." >&2
    exit 2
  fi
  if "$bindir/pg_ctl" -D "$run/data" status >/dev/null 2>&1; then
    echo "The fixture is already in use." >&2
    exit 2
  fi
else
  run="$(mktemp -d "$parent/ductdelta-load-XXXXXX")"
fi
if (( ${#run} > 82 )); then
  echo "Run path too long for Unix sockets. Use a shorter DD_LOAD_PARENT." >&2
  exit 2
fi
chmod 700 "$run"
exec 9>"$run/.lock"
flock -n 9 || { echo "The fixture is already in use." >&2; exit 2; }
mkdir -p -m 700 "$run/socket"
if [[ "$mode" != resume ]]; then
  printf '%s\n' "$profile" >"$run/profile"
  cp -- "$root/loadtest/design_point.js" "$run/design_point.js"
fi
servers=()
pg_started=0
cleanup(){
  local result=$?
  if (( ${#servers[@]} )); then
    kill "${servers[@]}" 2>/dev/null || true
    wait "${servers[@]}" 2>/dev/null || true
  fi
  # Keep the fixture intact if PostgreSQL refuses to stop.
  if "$bindir/pg_ctl" -D "$run/data" status >/dev/null 2>&1; then
    if (( ! pg_started )) || ! "$bindir/pg_ctl" -D "$run/data" -m fast -w stop >/dev/null 2>&1; then
      echo "PostgreSQL is still active. Retained the disposable cluster at $run" >&2
      return
    fi
  fi
  # Preserve diagnostics, but dispose of the synthetic records and credentials.
  if [[ "$profile" == full && "$result" != 0 && -f "$run/fixture.json" ]]; then
    echo "Retained seeded fixture. Re-run with: ./loadtest/run.sh full resume $run" >&2
  elif [[ -d "$run/data" && "${DD_LOAD_KEEP_DB:-0}" != 1 ]]; then
    rm -rf -- "$run/data"
    rm -f -- "$run/fixture.json"
  fi
  rm -f -- "$run/loadtest"
  echo "Load run artifacts: $run" >&2
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
echo "Load profile $profile in $run" >&2
if [[ "$mode" != resume ]]; then
  "$bindir/initdb" -D "$run/data" -U ductdelta_bootstrap --auth-local=trust --auth-host=reject -E UTF8 --locale=C >/dev/null
fi
if [[ "$profile" == full ]]; then
  maintenance="${DD_LOAD_MAINTENANCE_MEM:-5GB}"
  parallel="${DD_LOAD_INDEX_WORKERS:-4}"
else
  maintenance=128MB
  parallel=1
fi
pg_opts=("-c" "listen_addresses=" "-c" "unix_socket_directories=$run/socket" "-c" "unix_socket_permissions=0700"
         "-c" "maintenance_work_mem=$maintenance" "-c" "max_parallel_maintenance_workers=$parallel"
         "-c" "max_connections=250" "-c" "max_wal_size=2GB")
if [[ -n "${PGVECTOR_PREFIX:-}" ]]; then
  pg_opts+=("-c" "extension_control_path=\$system:$PGVECTOR_PREFIX/usr/share/postgresql/18"
             "-c" "dynamic_library_path=\$libdir:$PGVECTOR_PREFIX/usr/lib/postgresql/18/lib")
fi
"$bindir/pg_ctl" -D "$run/data" -l "$run/postgres.log" -w -o "$(printf "'%s' " "${pg_opts[@]}")" start >/dev/null
pg_started=1
if [[ "$mode" != resume ]]; then
"$bindir/psql" -h "$run/socket" -U ductdelta_bootstrap -d postgres -X -q -v ON_ERROR_STOP=1 <<'SQL'
CREATE ROLE ductdelta_owner LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
CREATE ROLE ductdelta_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
CREATE DATABASE ductdelta_load OWNER ductdelta_owner;
\connect ductdelta_load
CREATE EXTENSION vector;
SQL
fi
export DD_LOAD_OWNER_DSN="user=ductdelta_owner dbname=ductdelta_load host='$run/socket' sslmode=disable"
export DD_LOAD_APP_DSN="user=ductdelta_app dbname=ductdelta_load host='$run/socket' sslmode=disable"
go build -o "$run/loadtest" ./loadtest
if [[ "$mode" != resume ]]; then
  "$run/loadtest" seed -run-dir "$run" -profile "$profile" 2>&1 | tee "$run/seed.log"
else
  "$run/loadtest" migrate -run-dir "$run"
fi
"$bindir/psql" -h "$run/socket" -U ductdelta_bootstrap -d ductdelta_load -X -At -F, -v ON_ERROR_STOP=1 <<'SQL' >"$run/cardinality.csv"
SELECT 'tenants', count(*) FROM tenants UNION ALL
SELECT 'users', count(*) FROM users UNION ALL
SELECT 'documents', count(*) FROM documents UNION ALL
SELECT 'pages', count(*) FROM pages UNION ALL
SELECT 'fault_codes', count(*) FROM fault_codes UNION ALL
SELECT 'historical_jobs', count(*) FROM jobs WHERE status = 'closed' UNION ALL
SELECT 'fix_records', count(*) FROM fix_records UNION ALL
SELECT 'open_test_sessions', count(*) FROM sessions UNION ALL
SELECT 'database_bytes', pg_database_size(current_database()) UNION ALL
SELECT 'hnsw_index_bytes', pg_relation_size('pages_embedding');
SQL
"$run/loadtest" probe -run-dir "$run" >"$run/recall.json"
if [[ "$mode" == seed-only ]]; then exit 0; fi
port="${DD_LOAD_PORT:-18391}"
urls=()
for ((i=0; i<3; i++)); do
  addr="127.0.0.1:$((port+i))"
  "$run/loadtest" serve -run-dir "$run" -listen "$addr" >"$run/server-$i.log" 2>&1 &
  servers+=("$!")
  urls+=("http://$addr")
done
for url in "${urls[@]}"; do
  for ((i=0;i<100;i++)); do
    if curl -fsS "$url/readyz" >/dev/null 2>&1; then break; fi
    sleep 0.1
  done
  curl -fsS "$url/readyz" >/dev/null
done
base_urls="$(IFS=,; echo "${urls[*]}")"
echo "traffic_start_utc=$(date -u +%FT%TZ)" | tee "$run/traffic-start.txt"
FIXTURE_FILE="$run/fixture.json" LOAD_PROFILE="$profile" BASE_URLS="$base_urls" ARTIFACT_DIR="$run" \
  "${K6_BIN:-k6}" run "$run/design_point.js" 2>&1 | tee "$run/k6.log"
