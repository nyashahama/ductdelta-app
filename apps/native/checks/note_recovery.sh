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
test "$(adb shell getprop ro.kernel.qemu | tr -d '\r')" = 1 || test "$(adb shell getprop ro.boot.qemu | tr -d '\r')" = 1
adb shell pm clear com.ductdelta.mobile.nativepreview | grep -q Success
python3 -u checks/note_recovery.py || {
    adb logcat -b crash -d -t 100
    exit 1
}
