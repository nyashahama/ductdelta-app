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


def setup(access=True, inline_only=False):
    adb("reverse", "tcp:8787", "tcp:8787")
    shell("input keyevent KEYCODE_WAKEUP")
    shell("wm dismiss-keyguard")
    shell("pm clear", package)
    if access:
        shell("pm grant", package, "android.permission.RECORD_AUDIO")
    else:
        shell("pm revoke", package, "android.permission.RECORD_AUDIO")
        shell("pm set-permission-flags", package, "android.permission.RECORD_AUDIO user-set user-fixed")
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
    if inline_only:
        shell("wm size 640x1136")
        shell("wm density 320")
        shell("settings put system font_scale 2.0")
        time.sleep(2)
    tap("Note")
    find("Close note")
    wait_keyboard(True)
    shell("input text Vent")
    find("Vent")
    tap("Close note")
    wait_keyboard(False)
    find("Diagnosis")
    if access:
        tap("input-note", True)
        wait_keyboard(True)
        tag = "inline-large" if inline_only else "inline-regular"
        field = find("input-note", action=True)
        full = "Observation · Team note"
        expected = (full, "Team note") if inline_only else (full,)
        shot(tag)
        xml = screen()
        (out/(tag+".xml")).write_bytes(ET.tostring(xml))
        print(tag, [(n.get("text"), n.get("content-desc"), n.get("bounds")) for n in app_nodes(xml.iter("node")) if n.get("text") or n.get("content-desc")])
        assert field.get("focused") == "true" and field.get("text") == "Vent"
        assert full in [n.get("content-desc") for n in field.iter("node")]
        cue, = [n for n in app_nodes(xml.iter("node")) if n.get("text") in expected]
        assert cue.get("bounds") != "[0,0][0,0]", cue.attrib
        shell("input keyevent KEYCODE_BACK")
        wait_keyboard(False)
        shot(tag+"-rest")
        if inline_only:
            return
    find(record, True, action=True)
    assert not files()


def verify_after(label):
    find(record, action=True)
    hierarchy = list(screen().iter("node"))
    labels = [n.get("text") or n.get("content-desc") or "" for n in app_nodes(hierarchy)]
    assert not files()
    assert all(s not in labels for s in (cancel, "Stop and save", "Save voice note", "Discard recording"))
    print(label, "no scratch or pending action, controls", [s[:90] for s in labels if s])
    shot(label)
    return notice in labels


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


def run():
    setup()
    problems = []
    d, target = near_edge("normal")
    tap_node(target)
    started = time.monotonic()
    time.sleep(1)
    assert len(files()) == 1
    if not controls("01-tap", d):
        problems.append("timer and Cancel hidden at normal size")
    # No scrolling or gestures while the recording reaches its limit.
    time.sleep(max(0, 61.5 - (time.monotonic()-started)))
    assert not files()
    if not controls("02-limit",d,True):
        problems.append("missing confirmation or Discard at the limit")
    tap("Discard recording", True)
    assert not verify_after("03-discard")
    shell("wm size 640x1136")
    shell("wm density 320")
    shell("settings put system font_scale 2.0")
    time.sleep(2)
    d, target = near_edge("small")
    tap_node(target)
    started = time.monotonic()
    time.sleep(1)
    assert len(files()) == 1
    if not controls("04-small",d):
        problems.append("timer or Cancel hidden at 200%")
    time.sleep(max(0, 12.5 - (time.monotonic()-started)))
    if not controls("04b-two-digits",d):
        problems.append("timer or Cancel hidden after ten seconds at 200%")
    time.sleep(max(0, 61.5 - (time.monotonic()-started)))
    assert not files()
    if not controls("04c-limit",d,True):
        problems.append("missing confirmation or Discard at 200%")
    tap("Discard recording", True)
    assert not verify_after("04d-discard")
    tap(record, True)
    time.sleep(1)
    assert len(files()) == 1
    tap(cancel,True)
    assert not verify_after("05-cancel")
    tap("Note", True)
    find("Close note")
    assert find("Vent").get("class") == "android.widget.EditText"
    assert not files()

    shell("wm size reset")
    shell("wm density reset")
    shell("settings put system font_scale 1")
    time.sleep(2)
    setup(access=False)
    d, target = near_edge("denied")
    tap_node(target)
    find("Microphone access is off. You can type instead.")
    shot("06-denied")
    fail_actions = ("Open Settings", "Continue without voice")
    assert len(touch_targets(list(screen().iter("node")), int(160*d), fail_actions)) == 2
    tap(fail_actions[1])
    assert not verify_after("07-without")
    print("Results", problems)
    assert not problems, problems


try:
    run()
    setup(inline_only=True)
except Exception:
    shot("failed-audio")
    raise
finally:
    shell("wm size reset")
    shell("wm density reset")
    shell("settings put system font_scale 1")
