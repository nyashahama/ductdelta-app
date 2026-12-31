#!/usr/bin/env bash
set -euo pipefail
cd apps/native
bash checks/inspect/build.sh "$RUNNER_TEMP/inspect.apk"
adb install -t "$RUNNER_TEMP/inspect.apk"
python3 checks/device_fixture.py > fixture.log 2>&1 &
server=$!
trap 'kill "$server" || true' EXIT
adb install -r android/app/build/outputs/apk/debug/app-debug.apk
python3 checks/android.py || {
    cat fixture.log
    adb logcat -b main -d -s DuctDeltaList:I
    adb logcat -b crash -d -t 60
    exit 1
}
grep -F 'POST /v1/auth/email/verify HTTP/1.1" 401' fixture.log
grep -F 'POST /v1/auth/email/verify HTTP/1.1" 200' fixture.log
grep -F 'GET /__field/result HTTP/1.1" 200' fixture.log
grep -F 'DELETE /v1/auth/sessions/0199d809-a273-7d9d-84f7-110e64671939 HTTP/1.1" 429' fixture.log
grep -F 'POST /v1/sessions HTTP/1.1" 201' fixture.log
grep -E 'GET /v1/sessions/[0-9a-f-]{36}/events/s/photos/2 HTTP/1.1" 200' fixture.log
grep -E 'GET /v1/assets/[0-9a-f-]{36}/nameplate HTTP/1.1" 200' fixture.log
grep -E 'PATCH /v1/fix-records/[0-9a-f-]{36} HTTP/1.1" 200' fixture.log
grep -E 'PATCH /v1/fix-records/[0-9a-f-]{36} HTTP/1.1" 412' fixture.log
if [[ $(adb shell getprop ro.build.version.sdk | tr -d '\r') -ge 36 ]]; then
    test "$(grep -c 'PUT /__field/photo HTTP/1.1" 200' fixture.log)" = 1
fi

# CI uses the three-button Pixel 4 emulator. A local device may use gestures.
if [[ ${GITHUB_ACTIONS:-} == true ]]; then
    shots=(android-shots/{03,23,24,28,39,51,59,67,80,85,109}-*.png)
    sdk=$(adb shell getprop ro.build.version.sdk | tr -d '\r')
    if [[ $sdk == 35 ]]; then
        shots+=(android-shots/{94,95}-*.png)
        # The dark launch deliberately uses a navy navigation bar.
        java -Djava.awt.headless=true checks/AndroidBars.java android-shots/83-dark-system.png
    fi
    java -Djava.awt.headless=true -Dandroid.api="$sdk" checks/AndroidBars.java "${shots[@]}"
fi
