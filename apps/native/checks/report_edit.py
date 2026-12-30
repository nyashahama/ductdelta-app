"""Repeat the second edit on a disposable API 36 Pixel 4. Never double-submit a report."""
from pathlib import Path
import os

assert os.environ.get("GITHUB_ACTIONS") == "true"
source = Path(__file__).with_name("android.py").read_text()
exec(compile(source[:source.rindex('adb("reverse","tcp:8787"')], "android.py", "exec"))
assert "1" in {shell("getprop " + prop).strip() for prop in ("ro.kernel.qemu", "ro.boot.qemu")}
assert int(shell("getprop ro.build.version.sdk")) == 36
assert "1080x2280" in shell("wm size")


def setup():
    adb("reverse", "tcp:8787", "tcp:8787")
    shell("input keyevent KEYCODE_WAKEUP")
    shell("wm dismiss-keyguard")
    shell("pm clear", package)
    shell("am start -W -n", package + "/com.ductdelta.mobile.MainActivity")
    find("Send code")
    type_field("alex@example.test")
    tap("Send code", True)
    find("Verify & sign in")
    tap("android.widget.EditText")
    shell("input text", "123456")
    find("Your day")
    tap("Civic Center", True)
    find("Continue diagnosis", True)
    tap("Aero · AR-48 · A1452", True)
    tap("View report", True)
    find("Restricted airflow")
    save_report_edit("at filter")
    find("Service report")
    find("Restricted airflow at filter")
    tap("Edit report", True)
    find("Confirmed cause", True)
    shell("settings put secure show_ime_with_hard_keyboard 1")


def stress():
    original = "Restricted airflow at filter"
    extra = " Conflict"
    final = original + extra
    count = 16
    for i in range(count):
        sent, observed = [], []

        def observe(command):
            result = shell(command)
            if command == "dumpsys input_method":
                observed.append(re.findall(r"\bmCursorSelStart=(-?\d+)\s+mCursorSelEnd=(-?\d+)\b", result))
            else:
                sent.append(command)
            return result

        def read():
            return find("input-root_cause", action=True)

        tap("input-root_cause", True)
        wait_keyboard(True)
        if i in (1, 5, 9, 13):
            # Deliberately put the caret in the middle before asking for End.
            shell("input keyevent KEYCODE_MOVE_HOME " + " ".join(["KEYCODE_DPAD_RIGHT"] * 22))
        append_report_cause(read, observe, original, "Conflict")
        assert sent == ["input keyevent KEYCODE_MOVE_END", "input text %sConflict"]
        assert observed and set(observed[-1]) == {("28", "28")}
        assert read().get("text") == final
        print("Confirmed cause", i+1, "selections", observed, "exact", len(final))
        if i == 0:
            shot("first-complete")
        if i + 1 < count:
            shell("input keyevent", *(["KEYCODE_DEL"] * len(extra)))
            assert read().get("text") == original
            shell("input keyevent KEYCODE_BACK")
            wait_keyboard(False)

    target = form_action("Save edits", final)
    shot("last-complete")
    tap_node(target)
    find("Save edits?")
    find(final, True, contains=True)
    tap("Save edits", True)
    find("Report changed")
    find("Copy edits", True, action=True)
    shot("conflict")
    print("All 16 report edits verified before submission")


try:
    setup()
    stress()
except Exception:
    shot("failed-report-test")
    raise
