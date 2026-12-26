#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../ios"
python3 ../checks/fixture.py > ../fixture.log 2>&1 &
server=$!
trap 'kill "$server" || true; cat ../fixture.log' EXIT
xcodebuild -version
xcodegen generate
xcrun simctl list devices available | grep -E 'iPhone|iOS'

device=$(xcrun simctl list devices available -j | python3 -c '
import json, sys
devices = json.load(sys.stdin)["devices"]
phones = [d for runtime in sorted(devices, reverse=True) if "iOS-" in runtime for d in devices[runtime] if d["name"].startswith("iPhone")]
print(phones[0]["udid"])')
# Let Xcode use simulator ad-hoc signing. Unsigned apps cannot reliably
# access their own Keychain on recent simulator runtimes.
# Fail with a useful diagnostic when a hosted simulator never finishes booting.
python3 - "$device" <<'PY'
import subprocess, sys
try:
    subprocess.run(["xcrun","simctl","bootstatus",sys.argv[1],"-b"],check=True,timeout=360)
except subprocess.TimeoutExpired:
    raise SystemExit("error: Simulator did not boot within six minutes")
PY
echo "Simulator ready for the field walkthrough"
xcodebuild -project DuctDelta.xcodeproj -scheme DuctDelta -destination "platform=iOS Simulator,id=$device" \
  -derivedDataPath build/DerivedData -resultBundlePath build/Field.xcresult \
  -parallel-testing-enabled NO -test-timeouts-enabled YES -default-test-execution-time-allowance 600 test
