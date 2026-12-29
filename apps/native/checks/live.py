"""Run each native transport against a fresh disposable DuctDelta field-day API."""
import json
import os
import shutil
from pathlib import Path
import subprocess
import sys
import tempfile
import urllib.request
import xml.etree.ElementTree as ET

from pace import paced_queue

native = Path(__file__).resolve().parent.parent
repo = native.parent.parent

# A solid blue JPEG, small enough to share with both isolated test processes.
PHOTO = (
    "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAMCAgICAgMCAgIDAwMDBAYEBAQEBAgGBgUGCQgKCgkICQkKDA8MCgsOCw"
    "kJDRENDg8QEBEQCgwSExIQEw8QEBD/2wBDAQMDAwQDBAgEBAgQCwkLEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQ"
    "EBAQEBAQEBAQEBAQEBAQEBAQEBAQEBD/wAARCABAAFADAREAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAf/xA"
    "AUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFgEBAQEAAAAAAAAAAAAAAAAAAAcI/8QAFBEBAAAAAAAAAAAAAAAAAAAAAP/a"
    "AAwDAQACEQMRAD8AhTWqHgAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
    "AAAAAAAAAAP//Z"
)


def client(origin):
    if not origin.startswith("http://127.0.0.1:"):
        raise RuntimeError("The test server must be local")
    day = json.load(sys.stdin)
    # The Go harness supplies page records but its empty object store needs a
    # test PNG for each key. Never import customer documents.
    image = (repo / "apps/mobile/assets/icon.png").read_bytes()
    for page in day["pages"]:
        req = urllib.request.Request(f"{origin}/fixture/{page['key']}", data=image, method="PUT",
                                     headers={"Content-Type": "image/png"})
        with urllib.request.urlopen(req, timeout=10) as response:
            assert response.status == 200
    platform = os.environ["FIELD_CLIENT"]
    swift = ["swift-test"] if shutil.which("swift-test") else ["swift", "test"]
    command = (swift + ["--filter", "LiveTests"] if platform == "ios" else
               ["./gradlew", "testDebugUnitTest", "--tests", "*LiveTest*", "--rerun"])
    def run(endpoint):
        subprocess.run(command, cwd=native / platform, check=True,
                       env=dict(os.environ, FIELD_FIXTURE=endpoint, FIELD_PHOTO=PHOTO))

    scenario = os.environ.get("FIELD_SCENARIO")
    if scenario not in ("queue", "drain"):
        return run(origin)
    with paced_queue(origin) as (endpoint, samples):
        run(endpoint)
    # Exclude the single queued job that created the visit.
    phases = ["commit", "retry"] if scenario == "queue" else ["drain"]
    if len(samples) != len(phases) + 1:
        raise RuntimeError(f"Unexpected number of sync calls on {platform}: {len(samples)}")
    print(f"{platform} · 20 notes · 384 kbit/s per direction · 154 ms round trip")
    for phase, (sent, received, status, accepted, delivered) in zip(phases, samples[1:]):
        if status != 200:
            raise RuntimeError(f"Unexpected sync status {status}")
        print(f"{phase} · {sent} B up · {received} B down · API replied by {accepted:.3f} s · "
              f"response ready for phone by {delivered:.3f} s")
    if platform == "android":
        # Gradle captures standard output in the test result.
        folder = native / "android/app/build/test-results/testDebugUnitTest"
        report = ET.parse(folder / "TEST-com.ductdelta.mobile.LiveTest.xml")
        for line in report.findtext("system-out", "").splitlines():
            if line.startswith("Kotlin 20-note "):
                print(line)


def harness(case):
    platform, _, scenario = case.partition("-")
    # Substitute only the browser driver using Go's source overlay. The actual
    # HTTP server, scripted provider, database roles and migrations are unchanged.
    source = repo / "cmd/server/mobile_e2e_test.go"
    old = 'exec.CommandContext(ctx, "python3", script, front.URL)'
    new = 'exec.CommandContext(ctx, "python3", "../../apps/native/checks/live.py", front.URL)'
    original = source.read_text()
    assert original.count(old) == 1, "Review the mobile fixture driver"
    with tempfile.TemporaryDirectory(prefix="ductdelta-native-") as root:
        directory = Path(root)
        modified = directory / source.name
        modified.write_text(original.replace(old, new))
        overlay = directory / "overlay.json"
        overlay.write_text(json.dumps({"Replace": {str(source): str(modified)}}))
        (directory / "index.html").touch()
        subprocess.run(["go", "test", "-overlay=" + str(overlay), "-tags", "browser", "./cmd/server",
                        "-run", "^TestMobileFieldFlow$", "-count=1", "-v", "-timeout", "15m"],
                       cwd=repo, check=True, env=dict(os.environ, FIELD_CLIENT=platform, FIELD_SCENARIO=scenario,
                       MOBILE_WEB_DIST=str(directory), DUCTDELTA_REQUIRE_POSTGRES="1"))


if __name__ == "__main__":
    if len(sys.argv) == 2 and sys.argv[1].startswith("http://"):
        client(sys.argv[1])
    else:
        choices = [platform + suffix for suffix in ("", "-help", "-report", "-reopen", "-devices", "-safety", "-queue", "-drain")
                   for platform in ("ios", "android")]
        for name in sys.argv[1:] or choices:
            if name not in choices:
                raise SystemExit("Usage: python3 checks/live.py [" + "|".join(choices) + "]")
            harness(name)
