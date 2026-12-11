#!/usr/bin/env bash
# Start or stop a local PostgreSQL 18 cluster that listens only on a Unix socket
# inside the repository (.dev/pg). For local development only; tests create their
# own disposable clusters through internal/testkit.
#
# Usage: scripts/dev-db.sh up | down | status | reset
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
base="$root/.dev/pg"
data="$base/data"
sock="$base/run"
bindir="${PG_BINDIR:-$(pg_config --bindir)}"

if ! "$bindir/postgres" --version | grep -q ' 18\.'; then
  echo "PostgreSQL 18 is required; $bindir/postgres is $("$bindir/postgres" --version)" >&2
  exit 1
fi

up() {
  if [[ ! -d "$data" ]]; then
    mkdir -p "$sock"
    chmod 700 "$base" "$sock"
    "$bindir/initdb" -D "$data" -U ductdelta_bootstrap --auth-local=trust --auth-host=reject -E UTF8 --locale=C.UTF-8 >/dev/null
    fresh=1
  fi
  if ! "$bindir/pg_ctl" -D "$data" status >/dev/null; then
    opts=(-c "listen_addresses=" -c "unix_socket_directories=$sock" -c "unix_socket_permissions=0700")
    if [[ -n "${PGVECTOR_PREFIX:-}" ]]; then
      opts+=(-c "extension_control_path=\$system:$PGVECTOR_PREFIX/usr/share/postgresql/18"
             -c "dynamic_library_path=\$libdir:$PGVECTOR_PREFIX/usr/lib/postgresql/18/lib")
    fi
    "$bindir/pg_ctl" -D "$data" -l "$base/postgres.log" -w \
      -o "$(printf "'%s' " "${opts[@]}")" start >/dev/null
  fi
  if [[ -n "${fresh:-}" ]]; then
    "$bindir/psql" -h "$sock" -U ductdelta_bootstrap -d postgres -X -q -v ON_ERROR_STOP=1 <<'SQL'
CREATE ROLE ductdelta_owner LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
CREATE ROLE ductdelta_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
CREATE DATABASE ductdelta OWNER ductdelta_owner;
\connect ductdelta
CREATE EXTENSION vector;
SQL
  fi
  echo "PostgreSQL 18 running on $sock"
  echo "DATABASE_URL=postgres:///ductdelta?host=$sock&user=ductdelta_app"
  echo "DATABASE_OWNER_URL=postgres:///ductdelta?host=$sock&user=ductdelta_owner"
}

down() {
  [[ -d "$data" ]] && "$bindir/pg_ctl" -D "$data" -w stop -m fast >/dev/null && echo "stopped" || true
}

case "${1:-}" in
  up) up ;;
  down) down ;;
  status) "$bindir/pg_ctl" -D "$data" status ;;
  reset) down; rm -rf "$base"; up ;;
  *) echo "usage: $0 up|down|status|reset" >&2; exit 2 ;;
esac
