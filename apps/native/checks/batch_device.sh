#!/usr/bin/env bash
set -euo pipefail
cd apps/native
test "${GITHUB_ACTIONS:-}" = true
test -w /dev/kvm
adb install android/app/build/outputs/apk/debug/app-debug.apk
python3 -u checks/batch_device.py || {
    adb logcat -b crash -d -t 100
    exit 1
}
