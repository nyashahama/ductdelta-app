"""Inspect the customer-facing field while typing in the preview. Never submit."""
import os
from pathlib import Path

assert os.environ.get("GITHUB_ACTIONS") == "true"
helpers = Path(__file__).with_name("android.py").read_text()
exec(compile(helpers[:helpers.rindex('adb("reverse","tcp:8787"')], "android.py", "exec"))
assert "1" in {shell("getprop " + prop).strip() for prop in ("ro.kernel.qemu", "ro.boot.qemu")}
assert int(shell("getprop ro.build.version.sdk")) == 36
assert "1080x2280" in shell("wm size")
assert package == "com.ductdelta.mobile.nativepreview"

original = "Replaced the return air filter."
activity = package + "/com.ductdelta.mobile.MainActivity"


def form():
    shell("wm size reset")
    shell("wm density reset")
    shell("settings put system font_scale 1.0")
    shell("settings put secure show_ime_with_hard_keyboard 1")
    shell("input keyevent KEYCODE_WAKEUP")
    shell("wm dismiss-keyguard")
    shell("pm clear", package)
    shell("am start -W -n", activity)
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
    tap("Edit report", True)
    find("Confirmed cause", True)


def snap(label):
    xml = screen()
    (out/(label+".xml")).write_bytes(ET.tostring(xml))
    shot(label)
    rows = [(n.get("resource-id") or n.get("text") or n.get("content-desc"),n.get("bounds"))
            for n in app_nodes(list(xml.iter("node"))) if any(n.get(f) for f in ("resource-id","text","content-desc"))]
    print("Form", label, rows)


def type_work(label, size=None, scale=1):
    form()
    if size:
        shell("wm size",size)
        shell("wm density 320")
        shell("settings put system font_scale",scale)
        time.sleep(2)
    find("input-action",True,action=True)
    snap(label+"-start")
    tap("input-action", True)
    wait_keyboard(True)
    snap(label+"-focused")
    # Use the user's tap. End moves only to the line wrap and Ctrl+End can
    # leave selection unchanged on this IME. The sample here is all ASCII.
    assert original.isascii()
    field = find("input-action",action=True)
    assert field.get("focused") == "true" and field.get("text") == original
    state = shell("dumpsys input_method")
    cursor, = set(re.findall(r"\bmCursorSelStart=(-?\d+)\s+mCursorSelEnd=(-?\d+)\b", state))
    offset = int(cursor[0])
    print("Insert at", cursor)
    assert cursor[0] == cursor[1] and 0 <= offset <= len(original)
    shell("input text %sClean")
    expected = original[:offset]+" Clean"+original[offset:]
    assert find(expected).get("focused") == "true"
    wait_keyboard(True)
    time.sleep(0.6)
    snap(label+"-typing")
    shell("input keyevent KEYCODE_BACK")
    wait_keyboard(False)
    find("input-action",True,action=True)
    snap(label+"-done")
    shell("am force-stop",package)


try:
    adb("reverse","tcp:8787","tcp:8787")
    type_work("01-normal")
    type_work("02-small","640x1136")
    type_work("03-large","640x1136",1.5)
    type_work("04-largest","720x1280",2)
    assert "PATCH /v1/fix-records" not in Path("fixture.log").read_text()
except Exception:
    snap("failed-work")
    raise
finally:
    shell("wm size reset")
    shell("wm density reset")
    shell("settings put system font_scale 1.0")
