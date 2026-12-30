#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
test -n "${ANDROID_HOME:-}"
tools="$(find "$ANDROID_HOME/build-tools" -mindepth 1 -maxdepth 1 -type d | grep -E '/[0-9]+\.[0-9]+\.[0-9]+$' | sort -V | tail -1)"
sdk="$(find "$ANDROID_HOME/platforms" -name android.jar | grep -E '/android-[0-9.]+/android.jar$'|sort -V|tail -1)"
work="$(mktemp -d)"
trap 'rm -r "$work"' EXIT
mkdir "$work/classes"
javac --release 8 -classpath "$sdk" -d "$work/classes" Typing.java
"$tools/d8" --lib "$sdk" --min-api 30 --output "$work" "$work/classes/com/ductdelta/check/typing/Typing.class"
cat >"$work/AndroidManifest.xml" <<'XML'
<manifest xmlns:android="http://schemas.android.com/apk/res/android" package="com.ductdelta.check.typing">
    <uses-sdk android:minSdkVersion="30" android:targetSdkVersion="35" />
    <application android:testOnly="true" android:allowBackup="false" />
    <instrumentation android:name=".Typing" android:targetPackage="com.ductdelta.check.typing" />
</manifest>
XML
cd "$work"
"$tools/aapt2" link -I "$sdk" --manifest AndroidManifest.xml -o driver.apk
zip -q driver.apk classes.dex
"$tools/zipalign" -p 4 driver.apk ready.apk
keytool -genkeypair -keystore debug.jks -alias debug -keyalg RSA -keysize 2048 -validity 1 -dname CN=Emulator -storepass android -keypass android >/dev/null 2>&1
"$tools/apksigner" sign --ks debug.jks --ks-pass pass:android ready.apk
"$tools/apksigner" verify ready.apk
"$tools/aapt2" dump badging ready.apk | grep -E "^package: name='com.ductdelta.check.typing'"
if [[ "${1:-}" != --build-only ]]; then
    test "${GITHUB_ACTIONS:-}" = true
    test -w /dev/kvm
    adb install -t ready.apk
fi
