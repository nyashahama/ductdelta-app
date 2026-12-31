"""Follow-up navigation with Android system actions and a physical keyboard."""
from pathlib import Path
source = Path(__file__).with_name("android.py").read_text()
exec(compile(source[:source.rindex('adb("reverse","tcp:8787"')], "android.py", "exec"))

assert os.environ.get("GITHUB_ACTIONS") == "true"
assert "1" in {shell("getprop " + p).strip() for p in ("ro.kernel.qemu", "ro.boot.qemu")}
assert package == "com.ductdelta.mobile.nativepreview"
label = "Plan a follow-up"
activity = package + "/com.ductdelta.mobile.MainActivity"
api = int(shell("getprop ro.build.version.sdk").strip())
assert api in (26,35,36)


def launch():
    shell("am force-stop", package)
    shell("am start -W -n", activity)


def plan():
    find("Why is this open?", True)
    return shell("pidof", package).strip()


def open_visit():
    tap("Continue visit", True)
    find("Enter reading", True)


def accessibility():
    before = capture_window("initial", True)
    targets = clipped_controls(before)
    print("Partial actions", targets, flush=True)
    if not any(n.get("text") == label for n in before.iter("node")):
        find(label, True)
        capture_window("scrolled", True)
    report = shell("am instrument -w -r com.ductdelta.inspect/.Scroll")
    data = dict(re.findall(r"^INSTRUMENTATION_RESULT: (\w+)=(.*?)\r?$", report, re.M))
    print("Android accessibility", data, flush=True)
    (out / "focus.json").write_text(json.dumps(data))
    assert data.get("state") == "opened"
    assert plan() == pid
    capture_window("from-action", True)


def keyboard(tag):
    steps = []
    for index in range(30):
        shell("input keyevent KEYCODE_TAB")
        time.sleep(0.5)
        tree = capture_window(f"{tag}-tab-{index:02}")
        assert tree is not None
        focused = [n for n in tree.iter("node") if n.get("focused") == "true"]
        entry = [{"rect": n.get("bounds"), "texts": [q.get(k) for q in n.iter("node")
                 for k in ("text","content-desc") if q.get(k)]} for n in focused]
        print(tag, index, str(entry)[:131], flush=True)
        steps.append(entry)
        (out / (tag + ".json")).write_text(json.dumps(steps))
        if len(entry) == 1 and label in entry[0]["texts"]:
            capture_window(tag + "-focused", True)
            shell("input keyevent KEYCODE_ENTER")
            plan()
            capture_window(tag + "-opened", True)
            return
        if index >= 5 and steps[:3] == steps[-3:]:
            break
    raise AssertionError(f"Tab did not reach the named follow-up link on {tag}")


try:
    adb("reverse", "tcp:8787", "tcp:8787")
    shell("input keyevent KEYCODE_WAKEUP")
    shell("wm dismiss-keyguard")
    shell("settings put secure show_ime_with_hard_keyboard 1")
    launch()
    find("Send code")
    type_field("alex@example.test")
    tap("Send code", True)
    find("Verify & sign in")
    tap("android.widget.EditText")
    shell("input text", "123456")
    find("Your day")
    pid = shell("pidof", package).strip()
    open_visit()
    accessibility()
    for tag, scale in (("normal", "1.0"), ("larger", "2.0")):
        if tag == "larger":
            shell("wm size 640x1136")
            shell("wm density 320")
            shell("settings put system font_scale", scale)
            time.sleep(1.2)
        launch()
        find("Your day")
        open_visit()
        keyboard(tag)
    assert package not in shell("logcat -b crash -d -t 200")
finally:
    capture_window("end", True)
    shell("settings put system font_scale 1.0")
    shell("wm density reset")
    shell("wm size reset")
