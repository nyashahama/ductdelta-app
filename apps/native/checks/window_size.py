"""Check every viewer control on a private offline image during rotations and text changes."""
from itertools import combinations
from pathlib import Path
import struct

prior = Path(__file__).with_name("note_recovery.py").read_text()
exec(compile(prior[:prior.index("def run():")], "note_recovery.py", "exec"))
assert "1" in {shell("getprop " + k).strip() for k in ("ro.kernel.qemu", "ro.boot.qemu")}
assert shell("wm density").strip().endswith("320")
shell("settings put system font_scale 1.0")
assert float(shell("settings get system font_scale")) == 1
print("Navigation", shell("settings get secure navigation_mode").strip(), "rotation", rotate)
start()
find("Send code")
type_field("alex@example.test")
tap("Send code", True)
find("Verify & sign in", True)
tap("android.widget.EditText", True)
shell("input text", "123456")
find("Your day")
search_control()
tap("Continue visit", True)
find("Enter reading", True)
tap("View issue photo 1 of 2", True)
find("Zoom in")
check_issue_photo(1, 2)
tap("Next photo")
check_issue_photo(2, 2)
tap("Zoom in")
find("Reset", action=True)
tap("Reset")


def rects(nodes, number):
    by_tag = {}
    for tag, enabled in [
        ("Previous photo", number == 2),
        ("Next photo", number == 1),
        ("Zoom in", True),
        ("Zoom out", False),
        ("Reset", False),
        ("Done", True),
    ]:
        actions = [
            n for n in nodes if n.get("clickable") == "true" and any(
                tag in (a.get("text"), a.get("content-desc")) for a in n.iter("node")
            )
        ]
        assert len(actions) == 1, (tag, len(actions))
        action = actions[0]
        assert action.get("enabled") == str(enabled).lower(), tag
        by_tag[tag] = bounds(action)
    for title in [f"Issue photo {number} of 2", "Pinch or double tap to zoom"]:
        matches = [n for n in nodes if title in (n.get("content-desc"), n.get("text"))]
        assert len(matches) == 1, (title, len(matches))
        by_tag[title] = bounds(matches[0])
    return by_tag


def bounds(node):
    return tuple(int(x) for x in re.findall(r"-?\d+", node.get("bounds")))


def check_layout(frames, safe):
    left, top, right, bottom = safe
    for tag, (x,y,r,b) in frames.items():
        assert left <= x < r <= right and top <= y < b <= bottom, (tag, safe, (x,y,r,b))
        if tag.startswith("Issue photo"):
            continue
        assert min(r-x, b-y) >= 96, (tag, "smaller than 48 dp", (x,y,r,b))
    for (t, a), (u, b) in combinations(frames.items(), 2):
        assert min(a[2],b[2]) <= max(a[0],b[0]) or min(a[3],b[3]) <= max(a[1],b[1]), (t,u,a,b)


def size():
    return struct.unpack(">II", adb("exec-out", "screencap", "-p")[16:24])


def screen_at(key):
    image = adb("exec-out", "screencap", "-p")
    assert image.startswith(b"\x89PNG") and len(image) > 5000
    (out / (key + ".png")).write_bytes(image)
    return struct.unpack(">II", image[16:24])


def read_window(key, number):
    find(f"Issue photo {number} of 2", snapshot=True)
    data = adb("exec-out", "cat", "/sdcard/field.xml")
    (out / (key + ".xml")).write_bytes(data)
    xml = ET.fromstring(data)
    nodes = list(xml.iter("node"))
    return xml.get("rotation"), bounds(nodes[0]), rects(nodes, number)


def record(key, turn, dims, number=2):
    # Sample each live change twice, without sending input in between.
    # Preserve both windows and pixels so a stale tree isn't lost.
    expected = dims[::-1] if turn else dims
    start = time.monotonic()

    def elapsed():
        return round(time.monotonic() - start, 3)

    def sample(name):
        before = screen_at(name + "-before")
        t0 = elapsed()
        actual, safe, frames = read_window(name, number)
        t1 = elapsed()
        after = screen_at(name)
        print(name, t0, t1, before, after, actual, safe, frames["Previous photo"])
        evidence[name] = [t0, t1, before, after, actual, safe, frames]
        (out / "windows.json").write_text(json.dumps(evidence))
        assert before == after == expected, name
        assert actual == str(turn), (name, actual)
        assert 0 <= safe[0] < safe[2] <= expected[0] and 0 <= safe[1] < safe[3] <= expected[1], safe
        check_layout(frames, safe)
        return frames

    time.sleep(1.8)
    try:
        sample(key + "-early")
    except AssertionError as problem:
        print("Early reading", key, repr(problem))
    time.sleep(max(0, 5 - elapsed()))
    frames = sample(key)
    report[key] = frames
    (out / "photo.json").write_text(json.dumps(report))


evidence = {}
report = {}
pid = shell("pidof", package).strip()
check_control("disconnect", connected=False)
try:
    for scale in (2.0, 1.75, 1.3, 1.0):
        shell("settings put system font_scale", scale)
        assert float(shell("settings get system font_scale")) == scale
        for w, h in ((640, 1136), (720,1280)):
            shell("wm size", f"{w}x{h}")
            for stage, turn in enumerate((0,1,0)):
                shell(rotate + " lock", turn)
                record(f"{scale}-{w}-{stage}", turn, (w,h))
            tap("Zoom in")
            check_photo_zoom(find("Zoom in", snapshot=True), True)
            tap("Reset")
            check_photo_zoom(find("Zoom in", snapshot=True), False)
    verify_process(pid)
finally:
    check_control("reconnect", connected=True)
tap("Previous photo")
find("Zoom in")
record("backward", 0, (720,1280), 1)
tap("Next photo")
find("Zoom in")
record("forward", 0, (720,1280), 2)
# Repeat a failed page on the compact landscape as well as in portrait.
from android_controls import photo_retry_fits

errors=[]
check_control("disconnect", connected=False)
try:
    tap("Previous photo")
    check_issue_photo(1, 2)
    find("Try again")
    for scale in (1.0, 1.3, 1.75, 2.0):
        shell("settings put system font_scale", scale)
        assert float(shell("settings get system font_scale")) == scale
        for w, h in ((720,1280), (640, 1136)):
            shell("wm size", f"{w}x{h}")
            # Switching size and rotation in the same frame can leave
            # WindowManager upright on Android 14. Start from a known size.
            time.sleep(2)
            find("Try again")
            assert size() == (w,h)
            for turn in (1, 0):
                shell(rotate + " lock", turn)
                key = f"retry-{scale}-{w}-{turn}"
                time.sleep(5)
                before = screen_at(key+"-before")
                find("Issue photo 1 of 2")
                data = adb("exec-out", "cat", "/sdcard/field.xml")
                (out / (key + ".xml")).write_bytes(data)
                xml=ET.fromstring(data)
                after=screen_at(key)
                print(key, before, bounds(xml[0]), after)
                try:
                    assert before==after==((h,w) if turn else (w,h))
                    assert xml.get("rotation")==str(turn)
                    check_issue_photo(1,2)
                    assert any(n.get("text")=="Connect to the internet to open this photo." for n in xml.iter("node"))
                    if scale==2.0:
                        assert photo_retry_fits(xml.iter("node"),320), key
                except AssertionError as exc:
                    errors.append([key,repr(exc)])
    shell(rotate+" lock 1")
    time.sleep(4)
    find("Try again")
    assert screen_at("repeat-compact")== (1136,640)
    check_issue_photo(1,2)
finally:
    check_control("reconnect", connected=True)
tap("Try again")
find("Zoom in")
check_issue_photo(1, 2)
shot("restored")
tap("Next photo")
find("Zoom in")
check_issue_photo(2, 2)
tap("Done")
find("Diagnosis")
verify_process(pid)
assert len(evidence) == 52, len(evidence)
assert len(report) == 26, len(report)
assert not errors, errors
print("Verified 24 offline layouts, 2 online, 16 offline error layouts and recovery at 200% in landscape")
