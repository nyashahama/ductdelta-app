"""Validate the actual packaged apps, including the catalog used to interpret readings."""
from pathlib import Path


CATALOG = Path(__file__).resolve().parents[1] / "shared/units.json"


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
    catalog = app / "units.json"
    if not catalog.is_file() or catalog.read_bytes() != CATALOG.read_bytes():
        raise ValueError(f"{app} missing or mismatched units.json")


def verify_android_assets(archive, bundle):
    name = "base/assets/units.json" if bundle else "assets/units.json"
    if archive.namelist().count(name) != 1 or archive.read(name) != CATALOG.read_bytes():
        raise ValueError(f"{archive.filename} missing or mismatched {name}")
