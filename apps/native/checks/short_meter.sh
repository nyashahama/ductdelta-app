#!/usr/bin/env bash
set -euo pipefail
test "$GITHUB_ACTIONS" = true
cd apps/native
adb install -r android/app/build/outputs/apk/debug/app-debug.apk
result=0
if [[ $(adb shell getprop ro.build.version.sdk | tr -d '\r') = 35 ]]; then
    adb shell cmd overlay enable-exclusive --category com.android.internal.systemui.navbar.gestural
    for attempt in {1..30}; do
        mode=$(adb shell settings get secure navigation_mode | tr -d '\r')
        echo "Gesture navigation requested, active mode $mode"
        if [ "$mode" = 2 ]; then break; fi
        sleep 1
    done
    test "$mode" = 2
fi
for trial in ohm temperature pressure; do
    fixture=fixture
    if [ "$trial" != temperature ]; then fixture=meter_example; fi
    python3 checks/"$fixture".py "$trial" > "$fixture".log 2>&1 &
    server=$!
    trap 'kill "$server" || true' EXIT
    if ! python3 -u checks/short_meter.py "$trial"; then result=1; fi
    kill "$server"
    wait "$server" || true
    trap - EXIT
    test "$(grep -cE '(POST|PUT|PATCH) .*[/](sync|events|transcrib|recordings|uploads|attac)' "$fixture".log)" = 0
done
exit "$result"
