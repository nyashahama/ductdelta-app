#!/usr/bin/env bash
set -euo pipefail
test "$GITHUB_ACTIONS" = true
test -w /dev/kvm
cd apps/native
adb install android/app/build/outputs/apk/debug/app-debug.apk
case "$1" in
    gestural) mode=2 ;;
    threebutton) mode=0 ;;
    *) exit 2 ;;
esac
adb shell cmd overlay enable-exclusive --category "com.android.internal.systemui.navbar.$1"
for attempt in {1..30}; do
    test "$(adb shell settings get secure navigation_mode | tr -d '\r')" = "$mode" && break
    sleep 1
done
test "$(adb shell settings get secure navigation_mode | tr -d '\r')" = "$mode"
python3 checks/fixture.py >fixture.log 2>&1 &
server=$!
trap 'kill "$server" || true' EXIT
python3 -u checks/note_team.py "$mode"
