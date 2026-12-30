#!/usr/bin/env bash
set -euo pipefail
test "${GITHUB_ACTIONS:-}" == true
echo "Preview apk"
sha256sum apps/native/android/app/build/outputs/apk/debug/app-debug.apk
echo "Android $(adb shell getprop ro.build.version.release) SDK $(adb shell getprop ro.build.version.sdk)"
echo "System image $(adb shell getprop ro.build.fingerprint)"
echo "Page size $(adb shell getconf PAGE_SIZE)"
adb shell df -h /data
adb shell wm size
adb shell wm density
df -h .
if [[ $1 == tour ]]; then
    exec apps/native/checks/android.sh
fi
case "$1" in light|contrast) export DD_NAV_TRIAL="$1";; *) exit 1;; esac
cd apps/native
adb install -r android/app/build/outputs/apk/debug/app-debug.apk
python3 checks/platform_bars.py
