"""Check phone date picker controls and partial input on a synthetic follow-up."""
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



def capture(tag):
    root = capture_window(tag, True)
    assert root is not None
    items=[]
    for x in root.iter("node"):
        if x.get("clickable")=="true" and x.get('enabled')=='true':
            items.append([x.get("resource-id"),x.get("text"),x.get("content-desc"),x.get("bounds")])
    print(tag, len(items), str(items[:4])[:167], flush=True)
    return root


def existing():
    data = find('input-update_by', True, action=True)
    return data.get("text","")


def calendar(tag):
    assert existing()=='202'
    tap("Choose update date", True)
    time.sleep(1.2)
    snap=capture(tag)
    names={q.get("resource-id") for q in snap.iter("node")}
    print(tag, "dialog", sorted(x for x in names if x)[:14], flush=True)
    return snap


def resize(w,h,font):
    shell("wm size",f"{w}x{h}")
    shell("settings put system font_scale",str(font))
    time.sleep(1.6)


def exit_date():
    shell("input keyevent KEYCODE_BACK")
    time.sleep(0.7)
    assert existing()=="202", "Cancel changed the partial date"
    assert shell("pidof",package).strip()==pid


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
    tap(label,True)
    assert plan()==pid
    tap("input-update_by",True)
    shell("input text", "202")
    time.sleep(1)
    if keyboard_shown():
        shell("input keyevent KEYCODE_BACK")
        wait_keyboard(False)
    assert existing()=="202"
    capture("01-field")
    calendar("02-default")
    exit_date()
    shell("wm density 320")
    resize(640,1136,1)
    calendar("03-compact")
    exit_date()
    resize(640,1136,2)
    calendar("04-large")
    resize(1136,640,2)
    capture("05-turned")
    resize(640,1136,2)
    capture("06-upright")
    if any(q.get("resource-id")=="android:id/button1" or q.get("resource-id")=="android:id/datePicker" for q in screen().iter("node")):
        exit_date()
    else:
        assert existing()=="202"
    resize(1136,640,2)
    calendar("07-landscape")
    exit_date()
    resize(640,1136,1.5)
    calendar("08-medium")
    exit_date()
    resize(640,1136,2)
    snap=calendar("09-choice")
    confirm=[n for n in snap.iter("node") if n.get("resource-id")=="android:id/button1"]
    if confirm:
        tap_node(confirm[0])
        time.sleep(1)
        root=capture("10-date")
        text=existing()
        assert re.fullmatch(r"\d{4}-\d{2}-\d{2}",text), text
        print("Accepted calendar date",text,flush=True)
    else:
        print("No visible confirmation button",flush=True)
    assert shell("pidof",package).strip()==pid
    assert package not in shell("logcat -b crash -d -t 300")
finally:
    capture_window("end",True)
    shell("settings put system font_scale 1.0")
    shell("wm density reset")
    shell("wm size reset")
