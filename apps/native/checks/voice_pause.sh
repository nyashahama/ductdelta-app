#!/usr/bin/env bash
set -euo pipefail
test "$GITHUB_ACTIONS" = true
cd apps/native
python3 checks/device_fixture.py > fixture.log 2>&1 &
server=$!
trap 'kill "$server" || true' EXIT
adb install -r android/app/build/outputs/apk/debug/app-debug.apk
python3 -u checks/voice_pause.py
test "$(grep -cE '(POST|PUT|PATCH) .*[/](sync|events|transcrib|recordings|uploads|attac)' fixture.log)" = 0
echo "No sync, voice, upload or transcription requests."
python3 -u checks/match_compact.py
