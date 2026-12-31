"""Attempt real atomic draft writes on a disposable simulator in CI."""
import os
from pathlib import Path
import re
import signal
import stat
import subprocess
import sys
from threading import Event, Lock, Thread
from time import monotonic
from uuid import UUID
from device_fixture import DeviceHandler, DeviceServer

assert os.environ.get("GITHUB_ACTIONS") == "true"
assert os.environ.get("RUNNER_OS") == "macOS"
device = str(UUID(sys.argv[1])).upper()
bundle = "com.ductdelta.mobile.nativepreview"
held = {}
lock = Lock()

def block():
    with lock:
        assert not held
        raw = subprocess.check_output(
            ["xcrun", "simctl", "get_app_container", device, bundle, "data"],
            text=True, timeout=15,
        )
        container = Path(raw.strip()).resolve(strict=True)
        assert container.parent.parts[-4:] == ("data", "Containers", "Data", "Application")
        assert container.parent.parent.parent.parent.parent.name.upper() == device
        UUID(container.name)
        support = container / "Library" / "Application Support"
        assert support.resolve(strict=True) == support
        directory, = [p for p in support.iterdir() if p.is_dir() and re.fullmatch("[a-f0-9]{64}", p.name)]
        assert not directory.is_symlink() and directory.stat().st_uid == os.getuid()
        old = stat.S_IMODE(directory.stat().st_mode)
        assert old & 0o200
        held[directory] = old
        directory.chmod(old & ~0o222)
        assert not os.access(directory, os.W_OK)
        print("Only this preview's journal directory is read-only",flush=True)

def restore():
    with lock:
        for directory, mode in held.items():
            assert not directory.is_symlink()
            directory.chmod(mode)
            assert stat.S_IMODE(directory.stat().st_mode) == mode
            print("Restored original journal write access",flush=True)
        held.clear()

def preview_scratch():
    data = subprocess.check_output(["xcrun","simctl","get_app_container",
                                    device,bundle,"data"],text=True,timeout=30).strip()
    assert device in data.upper() and "/Containers/Data/Application/" in data
    scratch = Path(data) / "tmp"
    assert scratch.is_dir()
    return scratch

class Gesture:
    # The test driver blocks during a drag. Watch only the presence of the
    # recorder's temporary file on this disposable simulator, never its contents.
    def __init__(self, kind):
        assert kind in ("full","again","release","slide","scroll")
        self.kind = kind
        self.folder = preview_scratch()
        self.proof = None
        self.images = {}
        self.elapsed = []
        self.end = Event()
        self.ready = Event()
        self.thread = Thread(target=self.observe, daemon=True)
        self.thread.start()
        assert self.ready.wait(10)

    def observe(self):
        self.started = monotonic()
        while not self.end.is_set() and monotonic() - self.started < 225:
            current = monotonic() - self.started
            files = len(list(self.folder.rglob("dd-voice.*.m4a")))
            if not self.elapsed or self.elapsed[-1][1] != files:
                self.elapsed.append((round(current, 3), files))
            self.ready.set()
            if self.kind=="again" and not self.proof and files==1 and current-self.elapsed[-1][0]>=.55:
                self.proof=subprocess.Popen(["xcrun","simctl","io",device,"screenshot","build/screens/new-take.png"])
            if self.kind == "slide" and current - self.elapsed[-1][0] >= 0.72:
                key = {2: "pressed", 3: "off-target"}.get(len(self.elapsed))
                if key and key not in self.images:
                    self.images[key] = subprocess.Popen([
                        "xcrun", "simctl", "io", device, "screenshot", "build/screens/" + key + ".png"
                    ])
            self.end.wait(0.03)

    def finish(self):
        self.end.set()
        self.thread.join(3)
        elapsed = monotonic() - self.started
        print("DDPanel gesture", self.kind, self.elapsed, "end", round(elapsed, 3), flush=True)
        if self.thread.is_alive() or elapsed >= 225:
            return False
        counts = [item[1] for item in self.elapsed]
        if self.kind in ("scroll","slide"):
            if self.kind == "scroll":
                return counts == [0]
            if counts != [0, 1, 0]:
                return False
            active = self.elapsed[-1][0] - self.elapsed[-2][0]
            quiet = elapsed - self.elapsed[-1][0]
            print("DDPanel slide active", round(active, 3), "quiet before response", round(quiet, 3), flush=True)
            return (active > 1.75 and quiet > 2.5 and len(self.images)==2 and
                    all(p.wait(timeout=20)==0 for p in self.images.values()))
        if self.kind=="again":
            if counts==[0,1,0]:
                print("Fresh tap reached recorder cutoff",flush=True)
            return counts==[0,1] and self.proof and self.proof.wait(timeout=20)==0
        if counts!=[0,1,0]:
            return False
        active = self.elapsed[-1][0] - self.elapsed[-2][0]
        if self.kind=="full":
            return 56 <= active <= 61
        return self.kind=="release" and 1 <= active <= 6

gesture = None
class Recovery(DeviceHandler):
    def do_GET(self):
        global gesture
        if self.path in ("/__field/watch-full","/__field/watch-again","/__field/watch-release","/__field/watch-slide","/__field/watch-scroll"):
            assert gesture is None
            gesture=Gesture(self.path.split("-")[-1])
            return self.respond({"watching": True})
        if self.path=="/__field/stop-watch":
            assert gesture is not None
            ok=gesture.finish()
            gesture=None
            return self.respond({"ok": ok})
        if self.path == "/__field/allow-preview-microphone":
            subprocess.run(["xcrun","simctl","privacy",device,"grant","microphone",bundle],
                           check=True,timeout=30)
            return self.respond({"granted":True})
        if self.path == "/__field/voice-state":
            scratch = preview_scratch()
            count = len(list(scratch.rglob("dd-voice.*.m4a")))
            print("Voice temporary files", count, flush=True)
            assert count in (0,1)
            return self.respond({"active":count==1})
        if self.path == "/__field/hold-write":
            block()
            return self.respond({"held":True})
        if self.path == "/__field/restore-write":
            restore()
            return self.respond({"restored":True})
        return super().do_GET()

def stop(*_):
    raise SystemExit()

signal.signal(signal.SIGTERM,stop)
try:
    with DeviceServer(("127.0.0.1",8787),Recovery) as server:
        server.serve_forever()
finally:
    restore()
