"""An interrupted recording on a hosted AVD with host audio disabled. No audio leaves the AVD."""
import os
from pathlib import Path

assert os.environ.get("GITHUB_ACTIONS") == "true"
source = Path(__file__).with_name("android.py").read_text()
exec(compile(source[:source.rindex('adb("reverse","tcp:8787"')], "android.py", "exec"))
assert "1" in {shell("getprop " + prop).strip() for prop in ("ro.kernel.qemu", "ro.boot.qemu")}
assert int(shell("getprop ro.build.version.sdk")) in (35, 36)
assert package == "com.ductdelta.mobile.nativepreview"
activity = package + "/com.ductdelta.mobile.MainActivity"
record = "Record voice note"
cancel = "Cancel recording"


def files():
    return [n for n in shell("run-as", package, "ls", "cache").splitlines()
            if n.startswith("dd-voice.") and n.endswith(".m4a")]


def setup():
    adb("reverse", "tcp:8787", "tcp:8787")
    shell("input keyevent KEYCODE_WAKEUP")
    shell("wm dismiss-keyguard")
    shell("pm clear", package)
    shell("pm grant", package, "android.permission.RECORD_AUDIO")
    shell("am start -W -n", activity)
    find("Send code")
    type_field("alex@example.test")
    tap("Send code", True)
    find("Verify & sign in")
    tap("android.widget.EditText")
    shell("input text", "123456")
    find("Your day")
    tap("Continue visit", True)
    find("Enter reading", True)
    tap("Note")
    find("Visit note")
    wait_keyboard(True)
    shell("input text Vent")
    find("Vent")
    tap("Close note")
    wait_keyboard(False)
    find("Diagnosis")
    find(record, True, action=True)
    assert not files()


def begin(name):
    tap(record, True)
    find("Stop and save", True, action=True)
    find(cancel, True, action=True)
    assert len(files()) == 1
    shot(name)


def verify_after(label):
    find(record, True, action=True)
    hierarchy = list(screen().iter("node"))
    labels = [n.get("text") or n.get("content-desc") or "" for n in app_nodes(hierarchy)]
    assert not files()
    assert all(s not in labels for s in (cancel, "Stop and save", "Save voice note", "Discard recording"))
    print(label, "no scratch or pending action, controls", [s[:90] for s in labels if s])
    shot(label)
    return any("interrupted" in l.lower() for l in labels)


def run():
    setup()
    begin("01-recording")
    tap(cancel)
    assert not verify_after("02-cancelled")
    begin("03-recording")
    original = shell("pidof", package).strip()
    shell("input keyevent KEYCODE_HOME")
    time.sleep(1.4)
    assert not files()
    shell("am start -W -f 0x10200000 -n", activity)
    assert original and shell("pidof", package).strip() == original
    visible = verify_after("04-resumed")
    print("Visible notice after interruption:", visible)
    begin("05-retry")
    tap(cancel)
    assert not verify_after("06-cancelled")
    tap("Note", True)
    find("Visit note")
    assert find("Vent").get("class") == "android.widget.EditText"
    shot("07-retained")
    assert not files()
    print("Three starts, two cancellations and one interruption. Draft intact.")


try:
    run()
except Exception:
    shot("failed-audio")
    raise
