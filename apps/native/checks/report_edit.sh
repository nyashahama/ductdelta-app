#!/usr/bin/env bash
set -euo pipefail
test "${GITHUB_ACTIONS:-}" = true
cd apps/native
python3 checks/device_fixture.py > fixture.log 2>&1 &
server=$!
trap 'kill "$server" || true' EXIT
adb install -r android/app/build/outputs/apk/debug/app-debug.apk
python3 -u checks/report_edit.py || { tail -18 fixture.log; exit 1; }
test "$(grep -c 'PATCH /v1/fix-records/.* HTTP/1.1" 200' fixture.log)" = 1
test "$(grep -c 'PATCH /v1/fix-records/.* HTTP/1.1" 412' fixture.log)" = 1
