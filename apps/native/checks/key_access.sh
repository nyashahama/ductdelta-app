#!/usr/bin/env bash
set -euo pipefail
test "${GITHUB_ACTIONS:-}" = true
cd apps/native
bash checks/inspect/build.sh "$RUNNER_TEMP/inspect.apk"
adb install -t "$RUNNER_TEMP/inspect.apk"
python3 checks/device_fixture.py > fixture.log 2>&1 &
server=$!
trap 'kill "$server" || true' EXIT
adb install android/app/build/outputs/apk/debug/app-debug.apk
python3 -u checks/key_access.py
