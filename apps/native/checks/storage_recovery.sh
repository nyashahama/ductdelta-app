#!/usr/bin/env bash
set -euo pipefail
cd apps/native
test "${GITHUB_ACTIONS:-}" = true
test -w /dev/kvm
python3 checks/device_fixture.py > fixture.log 2>&1 &
server=$!
trap 'kill "$server" || true' EXIT
adb install android/app/build/outputs/apk/debug/app-debug.apk
python3 -u checks/storage_recovery.py || {
    adb logcat -b crash -d -t 100
    exit 1
}
