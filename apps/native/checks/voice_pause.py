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
    if shell("getprop ro.build.version.sdk").strip()=="35":
        tap("View issue photo 1 of 2",True)
        find("Zoom in")
        tap("Next photo")
        find("Zoom in")
        check_issue_photo(2,2)
        turn_issue_photo(2,2)
        retry_private_photo()
        check_issue_photo(2,2)
        tap("Previous photo")
        check_issue_photo(1,2)
        find("Zoom in")
        shot("130-recovered")
        tap("Done")
        find("Diagnosis")
        # The photo strip ends below the inline note. Match the device
        # walkthrough by reopening the visit from the saved job first.
        tap("Back")
        tap("Civic Center",True)
        tap("Continue diagnosis",True)
        find("Enter reading",action=True)
        shot("131-returned")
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


def motion(tag, kind, point, dest, ms, changes):
    # Sample only counts. Never read the recording.
    proc = subprocess.Popen(["adb","shell","input",kind,*map(str,point+dest),str(ms)])
    start = time.monotonic()
    trace, times = [], []
    def sample():
        count = len(files())
        dt = time.monotonic()-start
        times.append(dt)
        assert count in (0,1)
        if not trace or trace[-1][1] != count:
            trace.append((round(dt,3),count))
            print("Trace",tag,trace[-1])
    while proc.poll() is None:
        sample()
        assert time.monotonic()-start < ms/1000+30
        time.sleep(0.036)
    assert proc.returncode == 0
    released = time.monotonic()-start
    while time.monotonic()-start < released+1.0:
        sample()
        time.sleep(.045)
    log = dict(name=tag, point=point,destination=dest, trace=trace,release=round(released,3),
               samples=len(times),gap=round(max(b-a for a,b in zip([0]+times,times)),3))
    print("Gesture",log)
    (out/(tag+".json")).write_text(json.dumps(log))
    assert [c for t,c in trace] == changes
    if len(changes)==3:
        active=trace[2][0]-trace[1][0]
        assert active>0.25 and trace[2][0]<released-1
        if ms>=60000:
            assert 57 < active < 61,active

def midpoint(node):
    x,y,u,v=map(int,re.findall(r"-?\d+",node.get("bounds")))
    return [(x+u)//2,(y+v)//2]

def check_empty(tag):
    assert not files()
    xml=screen()
    labels=[n.get("text") or n.get("content-desc") or "" for n in app_nodes(xml.iter("node"))]
    (out/(tag+".xml")).write_bytes(ET.tostring(xml))
    shot(tag)
    assert not set(labels)&{cancel,"Stop and save","Save voice note","Discard recording",
                            "Open Settings","Continue without voice",notice}
    assert not any(s.startswith("Recording") for s in labels)
    return next((midpoint(n) for n in app_nodes(xml.iter("node")) if n.get("text")==record),None)

def run():
    setup()
    d,target = near_edge("normal")
    assert not files()
    screen_height=2280
    def center():
        for k in range(5):
            a=midpoint(find(record,True,action=True))
            x,y=a
            if screen_height*0.27<y<screen_height-190*d:
                return a
            step=round(134*d)*(1 if y < 0.27*screen_height else -1)
            shell("input swipe",70,1140,70,1140+step,1500)
        raise AssertionError("Record never reached center of screen")
    def ops():
        lines=shell("cmd appops get --user 0",package,"RECORD_AUDIO")
        return any("time=" in s.lower() for s in lines.splitlines() if "RECORD_AUDIO" in s)
    prior=ops()
    print("Prior access",prior)
    assert not prior
    # End each movement inside the app, beyond the voice button.
    for tag,dy,ms in [("01-slow-down",100,480),("02-slow-up",-100,480),
                      ("03-fast-down",100,165),("04-fast-up",-100,165)]:
        start=center()
        after=[start[0],start[1]+round(d*dy)]
        assert 30*d < after[1] < screen_height-50*d
        shot(tag+"-from")
        motion(tag,"swipe",start,after,ms,[0])
        button=check_empty(tag)
        print("Movement",tag,start,button)
        if button:
            assert (button[1]-start[1])*(1 if dy>0 else -1)>20*d,button
        assert not ops()
    start=center()
    motion("05-slide","draganddrop",start,[start[0],start[1]-round(120*d)],7800,[0,1,0])
    assert not verify_after("05-slide") and ops()
    start=center()
    shot("06-held-from")
    motion("06-held","swipe",start,start,63500,[0,1,0])
    assert not files()
    assert controls("06-held",d,True)
    tap("Discard recording",True)
    assert not verify_after("07-discarded")
    tap(record,True)
    time.sleep(1)
    assert len(files())==1 and controls("08-fresh",d)
    tap(cancel,True)
    assert not verify_after("09-cancel")
    strategy = shell("settings get secure show_ime_with_hard_keyboard").strip()
    print("Initial keyboard preference", strategy, shell("am get-config").splitlines()[0])
    assert strategy in ("0", "1")
    def ime_flags():
        state = shell("dumpsys input_method")
        # Read only the visibility and input-view flags, never any field data.
        return dict(re.findall(r"\b(m(?:DecorViewVisible|IsInputViewShown|InputShown|InputViewShown|ShowInputRequested|WindowVisible|ShowImeWithHardKeyboard|ImeWindowVis))=(true|false|\d+)\b",state))
    evidence = []
    issues = []
    text = "Vent"
    pid = shell("pidof", package).strip()
    for turn in range(8):
        tag = f"editor-{turn}"
        if turn % 2:
            tap(record,True)
            find(cancel,True,action=True)
            tap(cancel,True)
            find(record,action=True)
        # Each path gets both preferences after cancelling a take and on its own.
        preference = "1" if turn < 4 else "0"
        if turn==4:
            # Wait for Android to propagate the setting before presenting a field.
            shell("settings put secure show_ime_with_hard_keyboard",preference)
            time.sleep(14)
        assert shell("settings get secure show_ime_with_hard_keyboard").strip()==preference
        if turn % 4 >= 2:
            tap("More actions")
            tap("Add note")
            method = "more"
        else:
            tap("Note",True)
            method = "toolbar"
        opened = time.monotonic()
        find("Close note")
        initial = find(text)
        assert initial.get("class")=="android.widget.EditText"
        assert not files()
        shot(tag+"-first")
        shown = keyboard_shown()
        first = shown
        initial_focus = initial.get("focused")=="true"
        deadline = time.monotonic()+8
        while time.monotonic()<deadline and not shown:
            time.sleep(.18)
            shown=keyboard_shown()
        settled = round(time.monotonic()-opened,2)
        time.sleep(.5)
        field=find(text)
        focused=field.get("focused")=="true"
        (out/(tag+".xml")).write_bytes(adb("exec-out","cat","/sdcard/field.xml"))
        shot(tag+"-settled")
        shown=keyboard_shown()
        row=dict(tag=tag,first=first,initial_focus=initial_focus,settled=settled,shown=shown,
                 focused=focused,method=method,hardware=preference,flags=ime_flags())
        time.sleep(3)
        row['after']=ime_flags()
        shot(tag+"-later")
        print("Editor",row)
        evidence.append(row)
        (out/"editors.json").write_text(json.dumps(evidence))
        if not shown or not focused:
            issues.append(tag)
            tap_node(field)
            wait_keyboard(True)
        shell("input text",str(turn+1))
        text += str(turn+1)
        assert find(text).get("focused")=="true"
        if turn%2:
            shell("input keyevent KEYCODE_BACK")
            wait_keyboard(False)
            find("Close note")
        tap("Close note")
        wait_keyboard(False)
        find("Diagnosis")
        assert not files()
        assert shell("pidof", package).strip()==pid
    shell("settings put secure show_ime_with_hard_keyboard",strategy)
    assert text=="Vent12345678"
    assert not issues,issues
    assert package not in adb("logcat","-b","crash","-d").decode(errors="replace")
    print("Verified Note input at both hardware keyboard preferences. All digits retained.")
    print("Verified four swipes, a slide away and a fresh recording after the limit")

original = shell("settings get secure show_ime_with_hard_keyboard").strip()
assert original in ("0","1")
try:
    shell("settings put secure show_ime_with_hard_keyboard 1")
    run()
except Exception:
    shot("swipe-failure")
    print("Test failed. Active count",len(files()))
    raise
finally:
    shell("settings put secure show_ime_with_hard_keyboard",original)
