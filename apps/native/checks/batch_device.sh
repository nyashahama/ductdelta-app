#!/usr/bin/env bash
set -euo pipefail
test "${GITHUB_ACTIONS:-}" = true
test -w /dev/kvm
cd apps/native
root="$RUNNER_TEMP/handoff"
if [ "$1" = build ]; then
    umask 077
    mkdir -m 700 "$root"
    # This identity is unique to the emulator job. It never leaves the runner.
    openssl req -x509 -newkey rsa:2048 -nodes -days 2 \
        -subj "/CN=10.0.2.2" -addext 'subjectAltName=IP:10.0.2.2' \
        -keyout "$root/server.key" -out "$root/server.crt"
    cd android
    mkdir -p app/src/debug/res/raw
    cp "$root/server.crt" app/src/debug/res/raw/handoff.pem
    cat > app/src/debug/res/xml/test_network.xml <<'END'
<network-security-config>
    <base-config cleartextTrafficPermitted="false"/>
    <domain-config>
        <domain includeSubdomains="false">10.0.2.2</domain>
        <trust-anchors><certificates src="@raw/handoff"/></trust-anchors>
    </domain-config>
</network-security-config>
END
    ./gradlew assembleDebug -PductDeltaOrigin=https://10.0.2.2:8787
    git diff --exit-code -- app/src/main
    exit
fi
test "$1" = trial
test -e "$root/server.key"
adb install android/app/build/outputs/apk/debug/app-debug.apk
python3 -u checks/batch_device.py || {
    adb logcat -b crash -d -t 30
    exit 1
}
