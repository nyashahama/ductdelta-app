#!/usr/bin/env bash
# Both paths create a private Unix-socket PostgreSQL 18 cluster. TMPDIR can
# point at an encrypted filesystem when using operator-provided files.
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
case "$#" in
  0) test_name=TestLogicalRestoreDrill; test_timeout=10m ;;
  4)
    for file in "$1" "$2" "$3"; do
      [[ -f "$file" ]] || { echo 'restore inputs must be files' >&2; exit 2; }
    done
    [[ "$4" =~ ^[a-f0-9]{64}$ ]] || { echo 'expected SHA-256 must be lowercase hexadecimal' >&2; exit 2; }
    export DUCTDELTA_RESTORE_DUMP="$1" DUCTDELTA_RESTORE_COUNTS="$2" DUCTDELTA_RESTORE_OBJECT="$3" DUCTDELTA_RESTORE_SHA256="$4"
    for variable in DUCTDELTA_RESTORE_DUMP DUCTDELTA_RESTORE_COUNTS DUCTDELTA_RESTORE_OBJECT; do
      [[ "${!variable}" = /* ]] || printf -v "$variable" '%s/%s' "$PWD" "${!variable}"
    done
    test_name=TestSuppliedRestoreDrill
    test_timeout=0
    ;;
  *) echo 'usage: restore-drill.sh [dump expected-counts.tsv recovered-object expected-sha256]' >&2; exit 2 ;;
esac
unset DATABASE_URL DATABASE_OWNER_URL PGHOST PGHOSTADDR PGPORT PGUSER PGDATABASE PGSERVICE PGSERVICEFILE PGPASSWORD PGPASSFILE PGOPTIONS PGTARGETSESSIONATTRS
umask 077
cd "$root"
exec env DUCTDELTA_REQUIRE_POSTGRES=1 go test -tags smoke ./internal/store -run "^${test_name}$" -v -count=1 -timeout "$test_timeout"
