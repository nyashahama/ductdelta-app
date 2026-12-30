#!/usr/bin/env bash
set -euo pipefail
test "${GITHUB_ACTIONS:-}" == true
echo "Preview apk"
sha256sum apps/native/android/app/build/outputs/apk/debug/app-debug.apk
echo "Android $(adb shell getprop ro.build.version.release) SDK $(adb shell getprop ro.build.version.sdk)"
echo "System image $(adb shell getprop ro.build.fingerprint)"
echo "Page size $(adb shell getconf PAGE_SIZE)"
if [[ $1 == tour ]]; then
    exec apps/native/checks/android.sh
fi
if [[ $1 == issue ]]; then
    cd apps/native
    test -w /dev/kvm
    python3 checks/device_fixture.py >fixture.log 2>&1 &
    server=$!
    trap 'kill "$server" || true' EXIT
    adb install android/app/build/outputs/apk/debug/app-debug.apk
    python3 -u checks/platform_issue.py
    exit
fi
test "$1" == bars
cd apps/native
adb install -r android/app/build/outputs/apk/debug/app-debug.apk
python3 checks/platform_bars.py
