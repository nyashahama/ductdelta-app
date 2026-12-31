"""Attempt real atomic draft writes on a disposable simulator in CI."""
import os
from pathlib import Path
import re
import signal
import stat
import subprocess
import sys
from threading import Lock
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

class Recovery(DeviceHandler):
    def do_GET(self):
        if self.path == "/__field/allow-preview-microphone":
            subprocess.run(["xcrun","simctl","privacy",device,"grant","microphone",bundle],
                           check=True,timeout=30)
            return self.respond({"granted":True})
        if self.path == "/__field/voice-state":
            data = subprocess.check_output(["xcrun","simctl","get_app_container",
                                            device,bundle,"data"],text=True,timeout=30).strip()
            assert device in data.upper() and "/Containers/Data/Application/" in data
            scratch = Path(data) / "tmp"
            assert scratch.is_dir()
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
