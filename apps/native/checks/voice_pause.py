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
notice = "Recording interrupted. No audio was sent. Try again or type instead."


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
    assert notice not in [n.get("text") for n in screen().iter("node")]
    shot(name)


def verify_after(label):
    find(record, action=True)
    hierarchy = list(screen().iter("node"))
    labels = [n.get("text") or n.get("content-desc") or "" for n in app_nodes(hierarchy)]
    assert not files()
    assert all(s not in labels for s in (cancel, "Stop and save", "Save voice note", "Discard recording"))
    print(label, "no scratch or pending action, controls", [s[:90] for s in labels if s])
    shot(label)
    return notice in labels


def home(prefix):
    original = shell("pidof", package).strip()
    shell("input keyevent KEYCODE_HOME")
    time.sleep(1.4)
    assert not files()
    shell("am start -W -f 0x10200000 -n", activity)
    assert original and shell("pidof", package).strip() == original
    time.sleep(1)
    shot(prefix+"-return")
    assert verify_after(prefix+"-resumed")
    for t in (record, notice):
        n = find(t, action=t==record)
        print("On return", t, n.get("bounds"))


def simulated_call():
    # A synthetic, incoming modem event in this isolated, silent AVD only.
    number = "5550105"
    def command(*args):
        return adb("emu", "gsm", *args).decode().strip()
    assert "OK" in command("call", number)
    try:
        time.sleep(3)
        print("AVD ringing", command("list"))
        assert "OK" in command("accept", number)
        time.sleep(5)
        print("AVD connected", command("list"))
        print("scratch during interruption", len(files()))
    finally:
        print("End synthetic call", command("cancel", number))
    time.sleep(2)
    shell("am start -W -f 0x10200000 -n", activity)
    time.sleep(1.2)
    shot("09-system-interruption")
    if files():
        print("Modem simulation did not stop the audio session")
        tap(cancel, True)
        assert not files()
        return
    assert verify_after("09-call-return")
    print("Visible notice after simulated incoming call.")


def rotate():
    # Rotation may not interrupt recording. Check the actual recorder and
    # controls, then leave the app with the microphone at landscape width.
    rotation = shell("wm user-rotation").strip()
    original = shell("pidof", package).strip()
    try:
        begin("12-turn")
        clip = files()
        assert len(clip) == 1
        shell("wm user-rotation lock 1")
        time.sleep(2)
        assert original and original == shell("pidof", package).strip()
        shot("13-side")
        landscape = list(screen().iter("node"))
        labels = [n.get("text") or n.get("content-desc") or "" for n in app_nodes(landscape)]
        print("Sideways controls", labels)
        if files():
            assert files() == clip
            assert all(t in labels for t in ("Stop and save", cancel)) and notice not in labels
            print("The same active recording continued sideways.")
        else:
            assert verify_after("13-interrupted")
            begin("13-restart")
        home("14")
        assert verify_after("14-side")
        shell("wm user-rotation lock 0")
        time.sleep(2)
        shot("14-upright")
        assert verify_after("14-visible"), "Lost the visible warning when turning upright"
        begin("15-another")
        tap(cancel)
        assert not verify_after("16-cancel")
        tap("Note", True)
        find("Visit note")
        assert find("Vent").get("class") == "android.widget.EditText"
        shot("17-note")
        tap("Close note")
        wait_keyboard(False)
        find("Diagnosis")
        print("Rotate, return, retry and cancel preserved the typed note")
    finally:
        shell("wm user-rotation", rotation)


def hold(interrupt):
    target = find(record, True, action=True)
    left, top, right, bottom = map(int, re.findall(r"-?\d+", target.get("bounds")))
    x = (left + right) // 2
    y = (top + bottom) // 2
    assert x > 300 and 125 < y < 2180
    print("Hold at", x, y, "then", "leave" if interrupt else "slide away")
    assert not files()
    original = shell("pidof", package).strip()
    label = "21-press" if interrupt else "18-press"
    shell("input touchscreen motionevent DOWN", x, y)
    try:
        time.sleep(2)
        shot(label)
        assert len(files()) == 1
        find("Release to save", action=True, attempts=3)
        if interrupt:
            shell("input keyevent KEYCODE_HOME")
        else:
            shell("input touchscreen motionevent MOVE", 5, y)
        time.sleep(1.5)
        print("Scratch count before lifting", len(files()))
        assert not files()
    finally:
        shell("input touchscreen motionevent UP", 5, y)
    if interrupt:
        shell("am start -W -f 0x10200000 -n", activity)
    time.sleep(1)
    assert original and shell("pidof", package).strip() == original
    name = "22-release" if interrupt else "19-slide"
    shot(name)
    seen = verify_after(name+"-after")
    assert seen == interrupt, ("wrong notice after holding", interrupt, seen)
    print("Held gesture passed", name)


def run():
    setup()
    hold(False)
    hold(True)
    begin("23-retry")
    tap(cancel)
    assert not verify_after("24-cancelled")
    tap("Note", True)
    find("Visit note")
    assert find("Vent").get("class") == "android.widget.EditText"
    shot("25-retained")
    assert not files()
    print("Held slide, held interruption and hands-free Cancel. Draft intact.")


try:
    run()
except Exception:
    shot("failed-audio")
    raise
