"""Validate the actual packaged apps, including the catalog used to interpret readings."""
import plistlib
from pathlib import Path


CATALOG = Path(__file__).resolve().parents[1] / "shared/units.json"
SHARED = (CATALOG, CATALOG.with_name("data-use.txt"))


def verify_privacy(app):
    # Xcode may serialize a binary plist. Compare declarations, not encoding.
    try:
        data = plistlib.loads((app / "PrivacyInfo.xcprivacy").read_bytes())
    except (OSError, plistlib.InvalidFileException, ValueError) as exc:
        raise ValueError("Missing or unreadable iPhone privacy manifest") from exc
    source = CATALOG.parent.parent / "ios/DuctDelta/PrivacyInfo.xcprivacy"
    if data != plistlib.loads(source.read_bytes()):
        raise ValueError("Mismatched iPhone privacy manifest")


def verify_preview(info):
    name = "com.ductdelta.mobile.nativepreview"
    expected = {
        "CFBundleIdentifier": name,
        "CFBundleURLTypes": [{"CFBundleURLName": name, "CFBundleURLSchemes": ["ductdelta-preview"]}],
        "CFBundleSupportedPlatforms": ["iPhoneSimulator"],
        "DuctDeltaOrigin": "",
    }
    for key, value in expected.items():
        if info.get(key) != value:
            raise ValueError(f"Unexpected {key} for iPhone simulator preview")


def verify_ios_assets(app, info):
    expected = {"NSCameraUsageDescription", "NSMicrophoneUsageDescription"}
    prompts = {key for key in info if key.endswith("UsageDescription")}
    if prompts != expected:
        raise ValueError(f"Unexpected iPhone access prompts {sorted(prompts)}")
    if not all(isinstance(info[key], str) and info[key].strip() for key in expected):
        raise ValueError("Missing iPhone permission explanation")
    # Debug uses a local fixture. No blanket transport exceptions or domain
    # exceptions are permitted in the generic device build.
    transport = info.get("NSAppTransportSecurity", {})
    if not isinstance(transport, dict) or set(transport) - {"NSAllowsLocalNetworking"}:
        raise ValueError("Unexpected transport exception")
    for source in SHARED:
        packaged = app / source.name
        if not packaged.is_file() or packaged.read_bytes() != source.read_bytes():
            raise ValueError(f"{app} missing or mismatched {source.name}")
    verify_privacy(app)


def verify_android_assets(archive, bundle):
    for source in SHARED:
        name = ("base/assets/" if bundle else "assets/") + source.name
        if archive.namelist().count(name) != 1 or archive.read(name) != source.read_bytes():
            raise ValueError(f"{archive.filename} missing or mismatched {name}")
