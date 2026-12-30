#!/usr/bin/env bash
set -euo pipefail
cd apps/native
test "${GITHUB_ACTIONS:-}" = true
test -w /dev/kvm
python3 checks/device_fixture.py > fixture.log 2>&1 &
server=$!
trap 'kill "$server" || true' EXIT
adb shell cmd overlay enable-exclusive --category "com.android.internal.systemui.navbar.$1"
adb shell am wait-for-broadcast-barrier --flush-broadcast-loopers --flush-application-threads
expected=0
if [[ "$1" == gestural ]]; then expected=2; fi
test "$(adb shell settings get secure navigation_mode | tr -d '\r')" = "$expected"
echo "Testing notes in $1 mode"
adb install android/app/build/outputs/apk/debug/app-debug.apk
python3 -u checks/storage_recovery.py || {
    adb logcat -b crash -d -t 100
    exit 1
}
