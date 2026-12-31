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


def snapshot(key, turn, dims, number):
    w, h = dims
    expected = (h, w) if turn else (w, h)
    title = f"Issue photo {number} of 2"
    find(title, snapshot=True)
    data = adb("exec-out", "cat", "/sdcard/field.xml")
    (out / (key + ".xml")).write_bytes(data)
    xml = ET.fromstring(data)
    nodes = list(xml.iter("node"))
    frames = rects(nodes, number)
    safe = bounds(nodes[0])
    print(key, xml.get("rotation"), safe, frames["Previous photo"])
    shot(key)
    assert struct.unpack(">II", (out / (key+".png")).read_bytes()[16:24]) == expected, key
    assert xml.get("rotation") == str(turn), (key, xml.get("rotation"))
    assert 0 <= safe[0] < safe[2] <= expected[0] and 0 <= safe[1] < safe[3] <= expected[1], safe
    check_layout(frames, safe)
    report[key] = frames
    (out / "photo.json").write_text(json.dumps(report))


def record(key, turn, dims, number=2):
    time.sleep(2)
    try:
        snapshot(key, turn, dims, number)
    except (AssertionError, subprocess.CalledProcessError, ET.ParseError) as problem:
        print("Transition error", key, repr(problem))
        issues.append((key, str(problem)))
        if not (out / (key+".png")).exists():
            shot(key)
        time.sleep(4)
        try:
            snapshot(key+"-again", turn, dims, number)
        except (AssertionError, subprocess.CalledProcessError, ET.ParseError) as repeat:
            print("Persistent error", key, repr(repeat))
            issues.append((key+"-again", str(repeat)))
            if not (out / (key+"-again.png")).exists():
                shot(key+"-again")


report = {}
issues = []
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
tap("Done")
find("Diagnosis")
verify_process(pid)
assert not issues, issues
assert len(report) == 26, len(report)
print("Verified all six actions, caption and image over 24 offline views, then both directions online")
