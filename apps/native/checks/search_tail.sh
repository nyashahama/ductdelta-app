#!/usr/bin/env bash
set -euo pipefail
test "${GITHUB_ACTIONS:-}" = true
cd apps/native
adb install -r android/app/build/outputs/apk/debug/app-debug.apk
python3 -u checks/search_tail.py
