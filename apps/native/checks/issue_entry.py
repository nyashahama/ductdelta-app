"""Compare Gboard and hardware input on a disposable Android 16 test device."""
import os
from pathlib import Path

assert os.environ.get("GITHUB_ACTIONS") == "true"
code = Path(__file__).with_name("android.py").read_text()
exec(compile(code[:code.rindex('adb("reverse","tcp:8787"')], "android.py", "exec"))
assert "1" in {shell("getprop " + prop).strip() for prop in ("ro.kernel.qemu", "ro.boot.qemu")}
assert package == "com.ductdelta.mobile.nativepreview"
assert int(shell("getprop ro.build.version.sdk")) == 36
assert "1080x2280" in shell("wm size")
assert "inputmethod.latin" in shell("settings get secure default_input_method")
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
find("New job", True)
expected = "Check fan coil"
modes = ("immediate", "focused", "screen")
errors = []
for i in range(24):
    mode = modes[i % len(modes)]
    shell("settings put secure show_ime_with_hard_keyboard 0")
    tap("New job", True)
    find("Create job", True)
    shell("settings put secure show_ime_with_hard_keyboard 1")
    tap("android.widget.EditText")
    wait_keyboard(True)
    if mode == "focused":
        editor = find("input-fault", action=True)
        assert editor.get("focused") == "true" and editor.get("text") in ("", "What did the customer notice?")
    if mode == "screen":
        assert find("input-fault", action=True).get("focused") == "true"
        if i == 2:
            shot("keyboard")
        # Third key of row three on the stock Pixel 4 QWERTY keyboard.
        shell("input tap 432 1934")
        first = find("input-fault", action=True).get("text")
        if first.lower() != "c":
            shot(f"touch-{i}")
        shell("input text", "heck%sfan%scoil")
    else:
        shell("input text", "Check%sfan%scoil")
    editor = find("input-fault", action=True)
    actual = editor.get("text")
    print("Entered issue", i, mode, repr(actual), "focused", editor.get("focused"))
    match = actual.lower() == expected.lower() if mode == "screen" else actual == expected
    if not match:
        errors.append((i, mode, actual))
        shot(f"mismatch-{i}")
    if i < 3:
        shot(f"keyboard-{mode}")
    assert editor.get("focused") == "true" and len(actual) <= 20
    assert find("Draft saved on this phone").get("text")
    if i == 23:
        break
    shell("input keyevent KEYCODE_MOVE_END")
    shell("input keyevent", *(["KEYCODE_DEL"] * (len(actual) + 1)))
    empty = find("input-fault", action=True)
    assert not empty.get("text") or empty.get("text") == "What did the customer notice?", empty.attrib
    if keyboard_shown():
        shell("input keyevent KEYCODE_BACK")
        wait_keyboard(False)
    tap("Back")
    find("Your day")
print("Keyboard differences", errors)
assert not errors
