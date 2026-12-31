#!/usr/bin/env bash
# Build an independent test runner for the disposable Android emulator.
set -euo pipefail
src=$(cd "$(dirname "$0")" && pwd)
out=${1:?Destination APK required}
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
tools=$(find "$ANDROID_HOME/build-tools" -mindepth 1 -maxdepth 1 -type d -name '[0-9]*'|sort -V|tail -1)
platform="$ANDROID_HOME/platforms/android-37.2/android.jar"
if [[ ! -f "$platform" ]]; then
    platform=$(find "$ANDROID_HOME/platforms" -mindepth 2 -name android.jar |sort -V|tail -1)
fi
test -f "$platform" && test ! -e "$out"
javac --release 11 -classpath "$platform" -d "$scratch" "$src/Scroll.java"
"$tools/d8" --lib "$platform" --min-api 26 --output "$scratch" "$scratch/com/ductdelta/inspect/Scroll.class"
"$tools/aapt2" link -I "$platform" --manifest "$src/AndroidManifest.xml" -o "$scratch/test.apk"
(cd "$scratch";zip -q test.apk classes.dex)
"$tools/zipalign" 4 "$scratch/test.apk" "$scratch/aligned.apk"
keytool -genkeypair -keystore "$scratch/test.p12" -storepass android -alias lab -keyalg RSA -keysize 2048 -dname 'CN=Android Debug' -validity 3
"$tools/apksigner" sign --ks "$scratch/test.p12" --ks-pass pass:android --out "$out" "$scratch/aligned.apk"
"$tools/apksigner" verify "$out"
