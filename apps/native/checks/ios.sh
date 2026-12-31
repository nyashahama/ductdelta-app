#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../ios"
xcodebuild -version
xcodegen generate
xcrun simctl list devices available | grep -E 'iPhone|iOS'

device=$(xcrun simctl list devices available -j | python3 -c '
import json, platform, subprocess, sys
devices = json.load(sys.stdin)["devices"]
# Prefer a runtime supported by the installed SDK. Older Intel hosts can
# take minutes to respond to a single UI action on newer, mismatched runtimes.
sdk = subprocess.check_output(["xcrun","--sdk","iphonesimulator","--show-sdk-version"],text=True).strip()
versions = [(tuple(map(int,key.split("iOS-")[-1].split("-"))),pool) for key,pool in devices.items() if "iOS-" in key]
compatible = [(v,pool) for v,pool in versions if 17 <= v[0] <= int(sdk.split(".")[0])]
phones = [d for _,pool in sorted(compatible or versions, reverse=True) for d in pool if d["name"].startswith("iPhone")]
preferred = "iPhone SE (3rd generation)" if platform.machine() == "x86_64" else "iPhone 17 Pro"
print(next((d["udid"] for d in phones if d["name"] == preferred), phones[0]["udid"]))')
# Let Xcode use simulator ad-hoc signing. Unsigned apps cannot reliably
# access their own Keychain on recent simulator runtimes.
# A cold hosted device can take six minutes to reach SpringBoard.
# Include simctl setup and teardown in the bound, separate from the UI test.
python3 - "$device" <<'PY'
import subprocess, sys
try:
    subprocess.run(["xcrun","simctl","bootstatus",sys.argv[1],"-b"],check=True,timeout=600)
except subprocess.TimeoutExpired:
    raise SystemExit("error: Simulator boot did not complete within ten minutes")
PY
# The compact Intel simulator has reached the offline restart at the
# 30-minute mark. Give the full tour more time without relaxing any UI wait.
# The extra XCTest accessibility inventories run inside the tour.
walkthrough_seconds=3000
if [[ $(uname -m) == x86_64 ]]; then
  walkthrough_seconds=2400
fi
echo "Simulator ready for the field walkthrough"
python3 ../checks/ios_fixture.py "$device" > ../fixture.log 2>&1 &
server=$!
trap 'kill "$server" || true; cat ../fixture.log' EXIT
xcodebuild -project DuctDelta.xcodeproj -scheme DuctDelta -destination "platform=iOS Simulator,id=$device" \
  -derivedDataPath build/DerivedData -resultBundlePath build/Field.xcresult \
  -parallel-testing-enabled NO -test-timeouts-enabled YES -default-test-execution-time-allowance "$walkthrough_seconds" \
  -skip-testing:FieldUITests/UpgradeUITests test
grep -F 'POST /v1/auth/email/verify HTTP/1.1" 401' ../fixture.log
grep -F 'GET /__field/result HTTP/1.1" 200' ../fixture.log
grep -F 'DELETE /v1/auth/sessions/0199d809-a273-7d9d-84f7-110e64671939 HTTP/1.1" 429' ../fixture.log
grep -F 'POST /v1/sessions HTTP/1.1" 201' ../fixture.log
grep -E 'GET /v1/sessions/[0-9a-f-]{36}/events/s/photos/2 HTTP/1.1" 200' ../fixture.log
grep -E 'GET /v1/assets/[0-9a-f-]{36}/nameplate HTTP/1.1" 200' ../fixture.log
grep -E 'PATCH /v1/fix-records/[0-9a-f-]{36} HTTP/1.1" 200' ../fixture.log
grep -E 'PATCH /v1/fix-records/[0-9a-f-]{36} HTTP/1.1" 412' ../fixture.log
python3 ../checks/ios_upgrade.py "$device"
test "$(grep -c 'PUT /__field/photo HTTP/1.1" 200' ../fixture.log)" = 1

if [[ ${PACKAGE_SIMULATOR_PREVIEW:-} == 1 ]]; then
  ../checks/ios_preview.sh "$device"
fi
