"""Check the audience on both sides of the short keyboard layout boundary."""
from pathlib import Path
import sys

src = Path(__file__).with_name("android.py").read_text()
exec(compile(src[:src.rindex('adb("reverse","tcp:8787"')], "android.py", "exec"))
assert package == "com.ductdelta.mobile.nativepreview"
assert "1" in {shell("getprop " + prop).strip() for prop in ("ro.kernel.qemu", "ro.boot.qemu")}
assert shell("settings get secure navigation_mode").strip() == sys.argv[1]


def exercise():
    adb("reverse", "tcp:8787", "tcp:8787")
    shell("input keyevent KEYCODE_WAKEUP")
    shell("wm dismiss-keyguard")
    shell("settings put secure show_ime_with_hard_keyboard 1")
    shell("am start -W -n", package + "/com.ductdelta.mobile.MainActivity")
    find("Send code")
    type_field("alex@example.test")
    tap("Send code", True)
    find("Verify & sign in")
    tap("android.widget.EditText")
    shell("input text", "123456")
    find("Your day")
    tap("Continue visit", True)
    find("Diagnosis")
    shell("wm density 320")
    shell("wm size 640x1136")
    shell("settings put system font_scale 2.0")
    time.sleep(2)
    tap("Note")
    wait_keyboard(True)
    find("Team note")
    shot("00-empty")
    shell("input text Vent")
    compact_note_bounds("01-typed", False)
    shell("input keyevent KEYCODE_BACK")
    wait_keyboard(False)
    find("Visit note")
    find("Vent")
    find("Closing keeps this draft", contains=True)
    shot("02-review")
    tap("Close note")
    find("Diagnosis")
    shell("wm user-rotation lock 1")
    time.sleep(2)
    tap("Note")
    wait_keyboard(True)
    compact_note_bounds("03-side", True)
    if sys.argv[1] == "2":
        find("Save for team", action=True)
    shell("input text x")
    find("Ventx")
    shot("04-side-typed")
    tap("Close note")
    wait_keyboard(False)
    shell("wm user-rotation lock 0")
    time.sleep(2)
    tap("More actions")
    tap("Add note")
    wait_keyboard(True)
    find("Team note")
    form_action("Save note", "Ventx")
    shot("05-reopen")
    print("Kept audience after typing, rotation, close, and reopen. Draft Ventx")


try:
    exercise()
except Exception:
    shot("failed-note")
    raise
