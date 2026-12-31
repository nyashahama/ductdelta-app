"""Test the countdown only against the local fixture that rejects the request."""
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
    # End applies to the current visual line. Use it for the one-line case.
    # At large sizes check an insertion where the technician actually tapped.
    if scale == 1:
        move_to_end(lambda:find("input-action",action=True),shell,original)
    assert original.isascii()
    field = find("input-action",action=True)
    assert field.get("focused") == "true" and field.get("text") == original
    state = shell("dumpsys input_method")
    cursor, = set(re.findall(r"\bmCursorSelStart=(-?\d+)\s+mCursorSelEnd=(-?\d+)\b", state))
    offset = int(cursor[0])
    print("Insert at", cursor)
    assert cursor[0] == cursor[1] and 0 <= offset <= len(original)
    if scale == 1:
        assert offset == len(original)
    shell("input text %sClean")
    expected = original[:offset]+" Clean"+original[offset:]
    assert find(expected).get("focused") == "true"
    wait_keyboard(True)
    time.sleep(0.6)
    snap(label+"-typing")
    audience = "Work performed · Customer update"
    field = find("input-action", action=True)
    assert field.get("focused") == "true" and field.get("text") == expected
    assert audience in [n.get("content-desc") for n in field.iter("node")]
    visible = find(audience if scale == 1 else "Customer update")
    assert visible.get("text") == (audience if scale == 1 else "Customer update")
    target = find("Save edits", action=True)
    def box(node):
        return list(map(int,re.findall(r"-?\d+",node.get("bounds"))))
    a,b,c = box(visible),box(field),box(target)
    density = int(re.findall(r"density: (\d+)",shell("wm density"))[-1])/160
    assert 18*density <= a[3]-a[1] <= 42*density
    assert 0 < a[1] < a[3] <= b[1] and b[1]+48*density <= b[3] <= c[1],(a,b,c)
    print("Customer update visible",a,b,c)
    shell("input keyevent KEYCODE_BACK")
    wait_keyboard(False)
    find("input-action",True,action=True)
    snap(label+"-done")
    if scale == 2:
        width = int(size.split("x")[0])//2
        duration = {339:125, 343:103, 352:102, 320:16}.get(width, 123)
        Path("retry-preview").write_text(str(duration))
        tap("Save edits")
        find("Save edits?")
        find("Go back",action=True)
        snap(label+"-review")
        start = time.monotonic()
        tap("Save edits")
        find("Save in ",contains=True)
        warning = "Try again when the countdown ends."
        positions = []
        samples = []
        for tick in range(4 if width in (339,343,352,320) else 1):
            key = label+"-wait"+str(tick)
            snap(key)
            nodes = list(ET.parse(out/(key+".xml")).iter("node"))
            caption = set(n.get("text") for n in nodes)
            assert warning in caption and not any((s or "").startswith("Try again in ") for s in caption)
            countdown, = [n for n in nodes if (n.get("text") or "").startswith("Save in ")]
            cancel, = [n for n in nodes if n.get("text") == "Cancel"]
            buttons = []
            for child in (cancel, countdown):
                button, = [n for n in nodes if n.get("clickable")=="true" and child in n.iter("node")]
                buttons.append(button)
            assert buttons[0].get("enabled") == "true" and buttons[1].get("enabled") == "false"
            samples.append(int(re.search(r"[0-9]+", countdown.get("text"))[0]))
            positions.append(tuple(tuple(box(b)) for b in buttons))
        print("Sequence",width,samples,positions,"stable",len(set(positions))==1)
        if len(samples)>1:
            assert len(set(samples))>1 and all(a>=b for a,b in zip(samples,samples[1:]))
        assert len(set(positions)) == 1, positions
        if duration == 16:
            find("Save edits",action=True,attempts=18)
            elapsed = time.monotonic()-start
            print("Enabled after",elapsed)
            assert elapsed >= 16
            snap(label+"-expired")
            assert warning not in [n.get("text") for n in screen().iter("node")]
        find("Cancel",action=True)
        print("Checked rate limited state",label)
    shell("am force-stop",package)


try:
    adb("reverse","tcp:8787","tcp:8787")
    type_work("01-normal")
    type_work("02-small","640x1136")
    type_work("03-large","640x1136",1.5)
    assert "PATCH /v1/fix-records" not in Path("fixture.log").read_text()
    for width in (339,343,352,320,280,316,317,318,360):
        type_work(f"{width}-edge",f"{width*2}x1136",2)
    assert Path("fixture.log").read_text().count("PATCH /v1/fix-records") == 9
except Exception:
    snap("failed-work")
    raise
finally:
    shell("wm size reset")
    shell("wm density reset")
    shell("settings put system font_scale 1.0")
