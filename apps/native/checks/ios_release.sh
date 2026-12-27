#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../ios"
export DUCTDELTA_ORIGIN=https://field.example.test
export DUCTDELTA_BUILD_NUMBER=8712
export DUCTDELTA_APP_STORE_ID=1234567890
derived=build/ReleaseDerived

xcodegen generate
xcodebuild -project DuctDelta.xcodeproj -scheme DuctDelta -configuration Release \
  -destination 'generic/platform=iOS' -derivedDataPath "$derived" CODE_SIGNING_ALLOWED=NO \
  DUCTDELTA_APP_STORE_ID="$DUCTDELTA_APP_STORE_ID" \
  DUCTDELTA_ORIGIN="$DUCTDELTA_ORIGIN" DUCTDELTA_BUILD_NUMBER="$DUCTDELTA_BUILD_NUMBER" build

PYTHONPATH=../checks python3 - "$derived/Build/Products/Release-iphoneos/DuctDelta.app" <<'PY'
import os, plistlib, sys
from pathlib import Path
from release_assets import verify_ios_assets

app = Path(sys.argv[1])
if (app / "_CodeSignature").exists():
    sys.exit(f"{app} unexpectedly signed")
info = plistlib.loads((app / "Info.plist").read_bytes())
verify_ios_assets(app, info)
bundle_id = "com.ductdelta.mobile"
expected = {
    "UIDeviceFamily": [1],
    "UIUserInterfaceStyle": "Light",
    "UISupportedInterfaceOrientations": ["UIInterfaceOrientationPortrait"],
    "CFBundleIdentifier": bundle_id,
    "CFBundleURLTypes": [{"CFBundleURLName": bundle_id, "CFBundleURLSchemes": ["ductdelta"]}],
    "CFBundleShortVersionString": "2.0.0",
    "CFBundleVersion": os.environ["DUCTDELTA_BUILD_NUMBER"],
    "DuctDeltaOrigin": os.environ["DUCTDELTA_ORIGIN"],
    "DuctDeltaAppStoreID": os.environ["DUCTDELTA_APP_STORE_ID"],
}
for key, value in expected.items():
    if info.get(key) != value:
        sys.exit(f"{app} expected {key}={value!r}, got {info.get(key)!r}")

fonts = ["Geist-Regular.ttf", "Geist-Medium.ttf", "Geist-SemiBold.ttf", "GeistMono-Medium.ttf"]
if sorted(info.get("UIAppFonts", [])) != sorted(fonts):
    sys.exit(f"{app} unexpected UIAppFonts: {info.get('UIAppFonts')!r}")
assets = Path("../../mobile/assets/fonts")
for name in fonts + ["LICENSE.txt"]:
    if not (app / name).is_file() or (app / name).read_bytes() != (assets / name).read_bytes():
        sys.exit(f"{app} missing or mismatched {name}")
print(f"Verified {app} — {bundle_id} build {info['CFBundleVersion']}")
PY
