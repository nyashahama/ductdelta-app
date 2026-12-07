#!/usr/bin/env bash
# Apply design/schema.sql and design/schema_test.sql to a disposable PostgreSQL 18
# cluster that listens only on a Unix socket in a temporary directory, then remove
# the cluster. Never touches any other database.
#
# Environment:
#   PG_BINDIR        PostgreSQL 18 binaries (default: pg_config --bindir)
#   PGVECTOR_PREFIX  optional root of an extracted pgvector package, used when
#                    pgvector is not installed system-wide (PostgreSQL 18's
#                    extension_control_path and dynamic_library_path)
set -euo pipefail

design="$(cd "$(dirname "$0")/.." && pwd)"
bindir="${PG_BINDIR:-$(pg_config --bindir)}"
"$bindir/postgres" --version | grep -q ' 18\.' || { echo "PostgreSQL 18 required" >&2; exit 1; }

work="$(mktemp -d)"
cleanup() {
  "$bindir/pg_ctl" -D "$work/data" -m immediate stop >/dev/null 2>&1 || true
  rm -rf "$work"
}
trap cleanup EXIT

"$bindir/initdb" -D "$work/data" -U ductdelta_bootstrap --auth-local=trust --auth-host=reject -E UTF8 --locale=C.UTF-8 >/dev/null

opts=(-c "listen_addresses=" -c "unix_socket_directories=$work")
if [[ -n "${PGVECTOR_PREFIX:-}" ]]; then
  opts+=(-c "extension_control_path=\$system:$PGVECTOR_PREFIX/usr/share/postgresql/18"
         -c "dynamic_library_path=\$libdir:$PGVECTOR_PREFIX/usr/lib/postgresql/18/lib")
fi
"$bindir/pg_ctl" -D "$work/data" -l "$work/postgres.log" -w -o "$(printf "'%s' " "${opts[@]}")" start >/dev/null \
  || { cat "$work/postgres.log" >&2; exit 1; }

psql_bootstrap=("$bindir/psql" -X -q -h "$work" -U ductdelta_bootstrap -v ON_ERROR_STOP=1)
"${psql_bootstrap[@]}" -d postgres \
  -c "CREATE ROLE ductdelta_owner LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS" \
  -c "CREATE ROLE ductdelta_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS" \
  -c "CREATE DATABASE ductdelta OWNER ductdelta_owner"
"${psql_bootstrap[@]}" -d ductdelta -c "CREATE EXTENSION vector"
"$bindir/psql" -X -q -h "$work" -U ductdelta_owner -d ductdelta -f "$design/schema.sql"
"${psql_bootstrap[@]}" -d ductdelta -c "SET ROLE ductdelta_owner" -f "$design/schema_test.sql"
