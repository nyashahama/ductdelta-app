#!/usr/bin/env bash
set -euo pipefail
test "$GITHUB_ACTIONS" = true
cd apps/native
adb install -r android/app/build/outputs/apk/debug/app-debug.apk
result=0
for trial in ohm temperature; do
    fixture=fixture
    if [ "$trial" = ohm ]; then fixture=meter_example; fi
    python3 checks/"$fixture".py > "$fixture".log 2>&1 &
    server=$!
    trap 'kill "$server" || true' EXIT
    if ! python3 -u checks/short_meter.py "$trial"; then result=1; fi
    kill "$server"
    wait "$server" || true
    trap - EXIT
    test "$(grep -cE '(POST|PUT|PATCH) .*[/](sync|events|transcrib|recordings|uploads|attac)' "$fixture".log)" = 0
done
exit "$result"
