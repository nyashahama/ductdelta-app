#!/usr/bin/env bash
set -euo pipefail
cd apps/native
python3 checks/fixture.py > fixture.log 2>&1 &
server=$!
trap 'kill "$server" || true' EXIT
adb install -r android/app/build/outputs/apk/debug/app-debug.apk
python3 checks/android.py
