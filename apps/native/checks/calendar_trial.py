"""Check phone date picker controls and partial input on a synthetic follow-up."""
from pathlib import Path
from android_calendar import check_date_controls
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


def wheel_date(nodes):
    return [n.get('text') for n in nodes if n.get("resource-id")=="android:id/numberpicker_input"]


def change_year(root,tag):
    year,=[s for s in wheel_date(list(root.iter("node")))if re.fullmatch(r"[0-9]{4}",s)]
    target=str(int(year)+1)
    select,=[n for n in root.iter("node") if n.get("text")==target and n.get("class")=="android.widget.Button"]
    tap_node(select)
    time.sleep(1.2)
    snap=capture(tag)
    assert target in wheel_date(list(snap.iter("node")))
    return target


def validate_frames():
    for tag in ("03-compact","04-large","05-turned","06-upright","07-landscape","08-medium","09-choice","10-adjusted","12-again"):
        xml=ET.parse(out/(tag+".xml"))
        rows=list(xml.iter("node"))
        print(tag,wheel_date(rows),flush=True)
        check_date_controls(rows,320)


def existing():
    # Display density can recreate the activity, unlike an in-window rotation.
    # Verify the restored draft before returning to the field.
    for attempt in range(24):
        if keyboard_shown():
            shell("input keyevent KEYCODE_BACK")
            wait_keyboard(False)
        try:
            root=list(screen().iter("node"))
        except (ET.ParseError,subprocess.CalledProcessError):
            time.sleep(.5)
            continue
        rows=[q for q in root if q.get("package")==package]
        seen=[q.get("text","")for q in rows]
        if "Continue draft" in seen:
            assert "Update by 202" in seen,seen
            capture("draft-summary")
            tap("Continue draft", True)
            print("Verified and resumed partial draft",flush=True)
            continue
        if not rows:
            time.sleep(.6)
            continue
        data=[q for q in rows if q.get("resource-id")=="input-update_by"]
        icon=[q for q in rows if q.get("content-desc")=="Choose update date"]
        width,height=map(int,re.findall(r"(\d+)x(\d+)",shell("wm size"))[-1])
        if data and icon:
            l,t,r,b=map(int,re.findall(r"-?\d+",icon[0].get("bounds")))
            if b-t>=32 and r-l>=35 and t>=height*.11:
                return data[0].get("text","")
        # The keyboard can move the viewport even on cancel, and large text
        # reflows the form. Seek the accessory from either direction.
        reverse=any(s in seen for s in ("Tomorrow","Today","Save draft","Save follow-up")) and "Update customer by" not in seen
        beg,end=(39,65) if reverse else (69,40)
        shell("input swipe", width//11, height*beg//100, width//11, height*end//100,490)
        time.sleep(.47)
    print("Could not locate field", str(seen)[-257:],flush=True)
    raise AssertionError("Date field out of reach")


def calendar(tag):
    before=existing()
    assert before=='202',before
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
    restored=existing()
    assert restored=="202", ("Cancel changed the partial date",restored)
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
    existing()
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
    year=change_year(snap,"10-adjusted")
    resize(840,1650,1)
    grid=capture("11-grid")
    assert year in [n.get("text")for n in grid.iter("node")if n.get('resource-id')=="android:id/date_picker_header_year"]
    resize(1136,640,2)
    snap=capture("12-again")
    assert year in wheel_date(list(snap.iter('node')))
    tap_node(next(n for n in snap.iter("node")if n.get('resource-id')=="android:id/button2"))
    time.sleep(1.1)
    assert existing()=="202"
    resize(720,1280,2)
    snap=calendar("13-wide")
    assert year==change_year(snap,"14-changed")
    resize(640,1136,2)
    snap=capture("15-accept")
    confirm=[n for n in snap.iter("node") if n.get("resource-id")=="android:id/button1"]
    if confirm:
        tap_node(confirm[0])
        time.sleep(1)
        root=capture("16-date")
        text=existing()
        assert re.fullmatch(r"\d{4}-\d{2}-\d{2}",text), text
        print("Accepted calendar date",text,flush=True)
        assert text.startswith(year+"-"),text
        validate_frames()
    else:
        raise AssertionError("No visible confirmation button")
    assert shell("pidof",package).strip()==pid
    assert package not in shell("logcat -b crash -d -t 300")
finally:
    capture_window("end",True)
    shell("settings put system font_scale 1.0")
    shell("wm density reset")
    shell("wm size reset")
