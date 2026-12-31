#!/usr/bin/env bash
set -euo pipefail
cd apps/native
test "${GITHUB_ACTIONS:-}" = true
test -w /dev/kvm
python3 checks/device_fixture.py > fixture.log 2>&1 &
server=$!
trap 'kill "$server" || true' EXIT
adb install android/app/build/outputs/apk/debug/app-debug.apk
if [[ "$(adb shell getprop ro.build.version.sdk | tr -d '\r')" = 30 ]]; then
    bash checks/build_driver.sh
fi
python3 -u checks/typing_stop.py || {
    adb logcat -b crash -d -t 100
    exit 1
}
python3 -u checks/reopen.py
