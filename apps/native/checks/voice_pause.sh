#!/usr/bin/env bash
set -euo pipefail
test "$GITHUB_ACTIONS" = true
cd apps/native
python3 checks/device_fixture.py > fixture.log 2>&1 &
server=$!
trap 'kill "$server" || true' EXIT
adb install -r android/app/build/outputs/apk/debug/app-debug.apk
python3 -u checks/voice_pause.py
javac -d "$RUNNER_TEMP" checks/VoiceWarning.java
java -cp "$RUNNER_TEMP" VoiceWarning android-shots/{04-return,04-resumed,09-system-interruption,09-call-return,11-return,11-resumed,14-return,14-upright,22-release,22-release-after}.png
test "$(grep -cE '(POST|PUT|PATCH) .*[/](sync|events|transcrib|recordings|uploads|attac)' fixture.log)" = 0
echo "No sync, voice, upload or transcription requests."
