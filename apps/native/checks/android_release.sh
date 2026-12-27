#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../android"
origin=https://field.example.test
export DUCTDELTA_BUILD_NUMBER=8712

# Exercise the actual release dependency without compiling two extra builds.
reject_release() {
    local reason=$1 log
    shift
    if log=$(./gradlew --console=plain "$@" :app:preReleaseBuild 2>&1); then
        echo "Release unexpectedly accepted invalid input. Expected $reason" >&2
        exit 1
    fi
    if [[ $log != *"$reason"* ]]; then
        printf 'Expected rejection containing %s, got\n%s\n' "$reason" "$log" >&2
        exit 1
    fi
}
reject_release 'Supply -PductDeltaOrigin=' "$@" -PductDeltaOrigin=
DUCTDELTA_BUILD_NUMBER=invalid reject_release 'DUCTDELTA_BUILD_NUMBER must be' "$@" -PductDeltaOrigin="$origin"
reject_release 'ductDeltaPlayStore must be' "$@" -PductDeltaOrigin="$origin" -PductDeltaPlayStore=invalid
# Exercise the default private channel before opting into the store.
./gradlew "$@" -PductDeltaOrigin="$origin" :app:testReleaseUnitTest --tests '*UpdateLinkTests'
./gradlew "$@" -PductDeltaOrigin="$origin" -PductDeltaPlayStore=true \
    :app:testReleaseUnitTest :app:assembleRelease :app:bundleRelease :app:lintRelease

PYTHONPATH=../checks python3 - "$origin" <<'PY'
import os, re, subprocess, sys
from pathlib import Path
from tempfile import TemporaryDirectory
from zipfile import ZipFile
from release_assets import android_launcher, verify_android_assets

sdk = os.getenv("ANDROID_HOME") or os.getenv("ANDROID_SDK_ROOT")
if not sdk and Path("local.properties").exists():
    sdk = next((s[8:] for s in Path("local.properties").read_text().splitlines() if s.startswith("sdk.dir=")), None)
aapt = sdk and max(Path(sdk).glob("build-tools/*/aapt2"), default=None)
if not aapt:
    sys.exit("Set ANDROID_HOME to an SDK with Android build-tools installed")

outputs = Path("app/build/outputs")
apk = outputs / "apk/release/app-release-unsigned.apk"
bundle = outputs / "bundle/release/app-release.aab"
license_text = Path("../../mobile/assets/fonts/LICENSE.txt").read_bytes()
number = os.environ["DUCTDELTA_BUILD_NUMBER"]
origin = sys.argv[1].encode() + b"\0"

with TemporaryDirectory() as tmp:
    for path in (apk, bundle):
        manifest = path
        with ZipFile(path) as archive:
            verify_android_assets(archive, path == bundle)
            if path == bundle:
                # aapt2 reads protobuf manifests in a proto APK's root layout.
                manifest = Path(tmp) / "base.apk"
                with ZipFile(manifest, "w") as base:
                    base.writestr("AndroidManifest.xml", archive.read("base/manifest/AndroidManifest.xml"))
                    base.writestr("resources.pb", archive.read("base/resources.pb"))
                    for name in archive.namelist():
                        if name.startswith("base/res/") and name.endswith(".xml"):
                            base.writestr(name.removeprefix("base/"), archive.read(name))
                if any(re.fullmatch(r"META-INF/[^/]+\.SF", name, re.I) for name in archive.namelist()):
                    sys.exit(f"{path} unexpectedly signed")
            else:
                # Check the offsets in the installable APK. Play repackages the bundle.
                subprocess.run([aapt.with_name("zipalign"), "-c", "-P", "16", "4", path], check=True)
                result = subprocess.run([aapt.with_name("apksigner"), "verify", path], text=True, capture_output=True)
                if result.returncode != 1 or "Missing META-INF/MANIFEST.MF" not in result.stderr:
                    sys.exit(f"{path} expected an unsigned APK, got {result.stderr or 'a valid signature'}")
            # Release optimization shortens resource paths, so compare the bytes.
            if not any(i.file_size == len(license_text) and archive.read(i) == license_text for i in archive.infolist()):
                sys.exit(f"{path} missing the exact Geist license")
            store = b"https://play.google.com/store/apps/details?id=com.ductdelta.mobile\0"
            for value in (origin, store):
                if not any(value in archive.read(name) for name in archive.namelist() if name.endswith(".dex")):
                    sys.exit(f"{path} missing {value!r} in packaged code")

        badge = subprocess.check_output([aapt, "dump", "badging", manifest], text=True)
        expected = f"package: name='com.ductdelta.mobile' versionCode='{number}' versionName='2.0.0'"
        if not badge.startswith(expected):
            sys.exit(f"{path} expected {expected}, got {badge.splitlines()[0]}")
        permissions = set(re.findall(r"^uses-permission[^:]*: name='android\.permission\.([^']+)'", badge, re.M))
        if permissions != {"INTERNET", "ACCESS_NETWORK_STATE", "RECORD_AUDIO"}:
            sys.exit(f"{path} unexpected Android permissions {sorted(permissions)}")
        if "application-debuggable" in badge:
            sys.exit(f"{path} is debuggable")
        xml = subprocess.check_output([aapt, "dump", "xmltree", manifest, "--file", "AndroidManifest.xml"], text=True)
        resources = subprocess.check_output([aapt, "dump", "resources", manifest], text=True)
        icon = android_launcher(xml, resources)
        layers = subprocess.check_output([aapt, "dump", "xmltree", manifest, "--file", icon], text=True)
        if re.findall(r"E: (\S+)", layers) != ["adaptive-icon", "background", "foreground", "monochrome"]:
            sys.exit(f"{path} missing a launcher layer in {icon}")
        print(f"Android 8 and themed launcher layers present in {icon}")
        for key, value in {"scheme": '"ductdelta"', "usesCleartextTraffic": "false", "allowBackup": "false"}.items():
            actual = re.findall(rf":{key}\(0x\w+\)=(\S+)", xml)
            if actual != [value]:
                sys.exit(f"{path} expected {key}={value}, got {actual}")
        print(f"Verified {path} — {expected}")
PY
