#!/usr/bin/env bash
set -euo pipefail
cd apps/native
python3 checks/device_fixture.py > fixture.log 2>&1 &
server=$!
trap 'kill "$server" || true' EXIT
adb install -r android/app/build/outputs/apk/debug/app-debug.apk
python3 checks/issue_entry.py || {
    cat fixture.log
    adb logcat -b main -d -s DuctDeltaList:I
    adb logcat -b crash -d -t 60
    exit 1
}
grep -F 'POST /v1/auth/email/verify HTTP/1.1" 200' fixture.log
