#!/usr/bin/env bash
# Package the exact simulator build that passed the field and upgrade tours.
set -euo pipefail
cd "$(dirname "$0")/../ios"
device=$1
app=build/DerivedData/Build/Products/Debug-iphonesimulator/DuctDelta.app
archive=build/DuctDelta-simulator.zip
temporary=$(mktemp -d)
trap 'rm -rf "$temporary"' EXIT
ditto -c -k --norsrc --keepParent "$app" "$archive"
ditto -x -k "$archive" "$temporary"
restored=$temporary/DuctDelta.app
codesign --verify --deep --strict "$restored"
lipo "$restored/DuctDelta" -verify_arch "$(uname -m)"
PYTHONPATH=../checks python3 - "$restored" <<'PY'
import plistlib, sys
from pathlib import Path
from release_assets import verify_ios_assets, verify_preview

app = Path(sys.argv[1])
info = plistlib.loads((app / "Info.plist").read_bytes())
verify_preview(info)
verify_ios_assets(app, info)
PY
xcrun simctl install "$device" "$restored"
xcrun simctl launch --terminate-running-process "$device" com.ductdelta.mobile.nativepreview
