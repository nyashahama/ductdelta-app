#!/usr/bin/env bash
# No arguments runs the complete disposable synthetic drill.
# File arguments verify an operator-provided, decrypted backup on a new local
# socket-only PG18 cluster. Inputs may stay on an encrypted filesystem via TMPDIR.
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
if [[ $# -eq 0 ]]; then
  cd "$root"
  exec env DUCTDELTA_REQUIRE_POSTGRES=1 go test -tags smoke ./internal/store -run '^TestLogicalRestoreDrill$' -v -count=1
fi
if [[ $# -ne 4 ]]; then
  echo 'usage: restore-drill.sh [dump expected-counts.tsv recovered-object expected-sha256]' >&2
  exit 2
fi
dump="$1"; counts="$2"; object="$3"; digest="$4"
[[ -f "$dump" && -f "$counts" && -f "$object" && "$digest" =~ ^[a-f0-9]{64}$ ]]
actual="$(sha256sum < "$object")"; [[ "${actual%% *}" = "$digest" ]] || { echo 'object digest mismatch' >&2; exit 1; }
umask 077
work="$(mktemp -d)"
bin="${PG_BINDIR:-$(pg_config --bindir)}"
"$bin/postgres" --version | grep -q ' 18\.'
trap '"$bin/pg_ctl" -D "$work/db" -m fast -w stop >/dev/null 2>&1 || true; rm -rf -- "$work"' EXIT
"$bin/initdb" -D "$work/db" -U ductdelta_bootstrap --auth-local=trust --auth-host=reject --locale=C -E UTF8 >/dev/null
opts=(-c listen_addresses= -c "unix_socket_directories=$work" -c unix_socket_permissions=0700)
if [[ -n "${PGVECTOR_PREFIX:-}" ]]; then
  opts+=(-c "extension_control_path=\$system:$PGVECTOR_PREFIX/usr/share/postgresql/18" -c "dynamic_library_path=\$libdir:$PGVECTOR_PREFIX/usr/lib/postgresql/18/lib")
fi
"$bin/pg_ctl" -D "$work/db" -l "$work/postgres.log" -o "$(printf "'%s' " "${opts[@]}")" -w start >/dev/null
export PGHOST="$work" PGPORT=5432 PGUSER=ductdelta_bootstrap PGDATABASE=postgres
psql=("$bin/psql" -X -q -v ON_ERROR_STOP=1)
"${psql[@]}" -c 'CREATE ROLE ductdelta_owner LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS' -c 'CREATE ROLE ductdelta_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS' -c 'CREATE DATABASE ductdelta OWNER ductdelta_owner'
export PGDATABASE=ductdelta
"${psql[@]}" -c 'CREATE EXTENSION vector'
start=$SECONDS
"$bin/pg_restore" --exit-on-error --single-transaction --dbname=ductdelta "$dump"
"${psql[@]}" -At -F $'\t' -f "$root/scripts/backup-counts.sql" > "$work/actual.tsv"
diff -u "$counts" "$work/actual.tsv"
(cd "$root" && DATABASE_OWNER_URL="postgres:///ductdelta?host=$work&user=ductdelta_owner" go run ./cmd/admin migrate up)
echo "Verified $((SECONDS-start))s restore, $(wc -l < "$work/actual.tsv") table counts and object SHA-256 $digest."
