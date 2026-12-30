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
        held = find("Release to save", action=True, attempts=3)
        print("Held bounds before",target.get("bounds"),"after",held.get("bounds"))
        cx,cy,ex,ey=map(int,re.findall(r"-?\d+",held.get("bounds")))
        assert cx <= x < ex and cy <= y < ey, "Record moved away from the held finger"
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


def near_edge(tag):
    density = int(re.findall(r"density: (\d+)", shell("wm density"))[-1])
    d = density / 160
    for step in range(7):
        node = find(record, True, action=True)
        left, top, right, bottom = map(int,re.findall(r"-?\d+",node.get("bounds")))
        screen_height = 1136 if tag == "small" else 2280
        gap = (screen_height - (bottom + top) // 2) / d
        print("Preparing tap", tag, gap, "dp above bottom")
        if 78 <= gap <= 142:
            shot(tag+"-ready")
            return d, node
        move = max(-screen_height*0.44,min(screen_height*0.44, (gap - 107) * d))
        start = round(screen_height * (0.32 if move>0 else 0.71))
        shell("input swipe", 70, start, 70, start + round(move + (9*d if move>0 else -9*d)), 1800)
    raise AssertionError("Could not position Record near the bottom")


def controls(tag,d,review=False):
    # Read without scrolling. The visible minimum target matters more than node existence.
    shot(tag)
    tree = list(screen().iter("node"))
    labels = [n.get("text") for n in app_nodes(tree) if n.get("text")]
    buttons = ("Save voice note", "Discard recording") if review else ("Stop and save", cancel)
    boxes = touch_targets(tree, int(160*d), buttons)
    prefix = "Recording ready." if review else "Recording voice note · "
    lines=[label for label in labels if label.startswith(prefix)]
    print("At rest",tag,"visible",boxes,"status",lines)
    return set(boxes) == set(buttons) and len(lines) == 1


def with_keyboard():
    # Start in the real note input. A normal bottom-to-top test swipe would hit the keyboard.
    shell("settings put secure show_ime_with_hard_keyboard 1")
    d,target = near_edge("small")
    tap("Vent")
    wait_keyboard(True)
    time.sleep(1)
    shot("26-keyboard")
    for attempt in range(12):
        tree = list(screen().iter("node"))
        box=touch_targets(tree,int(160*d),[record]).get(record)
        if box: break
        shell("input swipe 40 420 40 228 910")
    assert box and box[3] < 860 and keyboard_shown(), box
    assert not files()
    shot("27-typing-record")
    shell("input tap", (box[0]+box[2])//2, (box[1]+box[3])//2)
    time.sleep(2)
    assert len(files()) == 1
    print("Typing then recording, IME", keyboard_shown(), "target",box)
    available = controls("28-keyboard-recording", d)
    covered = keyboard_shown()
    if covered:
        shell("input keyevent KEYCODE_BACK")
        wait_keyboard(False)
    find(cancel,True,action=True)
    tap(cancel,True)
    assert not files()
    tap("Note")
    field=find("Vent")
    assert field.get("class") == "android.widget.EditText"
    shot("29-retained")
    assert available, "Keyboard left too little room for recording controls"
    assert not covered, "Keyboard stayed up as the hands-free recording began"


def run():
    setup()
    near_edge("normal")
    hold(False)
    hold(True)
    begin("01-recording")
    tap(cancel)
    assert not verify_after("02-cancelled")
    begin("03-recording")
    home("04")
    print("Visible notice after leaving the app.")
    begin("05-retry")
    tap(cancel)
    assert not verify_after("06-cancelled")
    tap("Note", True)
    find("Visit note")
    assert find("Vent").get("class") == "android.widget.EditText"
    shot("07-retained")
    assert not files()
    print("Three starts, two cancellations and one interruption. Draft intact.")
    tap("Close note")
    wait_keyboard(False)
    find("Diagnosis")
    begin("08-call")
    simulated_call()
    rotate()
    shell("wm size 640x1136")
    shell("wm density 320")
    shell("settings put system font_scale 2.0")
    time.sleep(2)
    begin("10-compact")
    home("11")
    assert not files()
    print("Compact interruption at 200% text complete.")
    with_keyboard()


try:
    run()
except Exception:
    shot("failed-audio")
    raise
