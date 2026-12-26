#!/usr/bin/env bash
set -euo pipefail
cd apps/native
python3 checks/device_fixture.py > fixture.log 2>&1 &
server=$!
trap 'kill "$server" || true' EXIT
adb install -r android/app/build/outputs/apk/debug/app-debug.apk
python3 checks/android.py || { cat fixture.log; adb logcat -b crash -d -t 60; exit 1; }
grep -F 'POST /v1/auth/email/verify HTTP/1.1" 401' fixture.log
grep -F 'POST /v1/auth/email/verify HTTP/1.1" 200' fixture.log
grep -F 'GET /__field/result HTTP/1.1" 200' fixture.log
grep -F 'DELETE /v1/auth/sessions/0199d809-a273-7d9d-84f7-110e64671939 HTTP/1.1" 429' fixture.log
grep -F 'POST /v1/sessions HTTP/1.1" 201' fixture.log
grep -F 'GET /v1/sessions/visit/events/s/photos/2 HTTP/1.1" 200' fixture.log
grep -F 'GET /v1/assets/unit/nameplate HTTP/1.1" 200' fixture.log
grep -F 'PATCH /v1/fix-records/report HTTP/1.1" 200' fixture.log
grep -F 'PATCH /v1/fix-records/report HTTP/1.1" 412' fixture.log
