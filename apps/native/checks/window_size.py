"""Exercise live resizing after leaving a rotated photo, including drafts with a trailing point."""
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
shell("wm size 640x1136")
shell("settings put system font_scale 2.0")
time.sleep(3)
check_issue_photo(2, 2)
shot("01-large-photo")
shell("settings put system font_scale 1.0")
shell("wm size 720x1280")
time.sleep(2)
check_issue_photo(2, 2)
for turn, label in ((1,"02-turned"), (0,"03-upright")):
    shell(rotate+" lock", str(turn))
    time.sleep(2)
    check_issue_photo(2, 2)
    shot(label)
    assert struct.unpack(">II", (out / (label + ".png")).read_bytes()[16:24]) == (
        (1280,720) if turn else (720,1280)
    )
tap("Done")
find("Diagnosis")
tap("Back")
find("Your day")
tap("Continue visit", True)
tap("Enter reading", True)
find("Save reading")
for c in "54.":
    tap(c)
find("54.")
pid = shell("pidof", package).strip()
seen = {}
issues = []
report = {}
status = "Offline · Viewing saved work"

def verify(label, size, scale=1, offline=False):
    time.sleep(2.5)
    tag = label + "-" + size
    nodes = find("54.", snapshot=True)
    shot(tag)
    expected = tuple(map(int, size.split("x")))
    assert struct.unpack(">II", (out / (tag + ".png")).read_bytes()[16:24]) == expected
    assert float(shell("settings get system font_scale")) == scale
    assert shell("wm density").strip().endswith("320")
    verify_process(pid)
    values = [(n.get("text") or n.get("content-desc")) for n in nodes]
    assert "Expected 55 ± 3 °F" in values
    assert (status in values) == offline, (tag, values[:8])
    xml = ET.Element("hierarchy")
    for n in nodes:
        if n.get("clickable")=="true":
            xml.append(n)
    ET.ElementTree(xml).write(out / (tag + ".xml"), encoding="utf-8")
    try:
        controls = check_meter_targets(
            nodes, status if offline else None, beside="°F" if size == "640x1136" and scale==2 else None
        )
        for left, top, right, bottom in controls.values():
            assert 0 <= left < right <= expected[0] and 0 <= top < bottom <= expected[1]
        for (x, y, r, b), (w, t, s, h) in combinations(controls.values(), 2):
            assert r <= w or s <= x or b <= t or h <= y, "Overlapping targets"
        assert seen.setdefault((size, scale), controls) == controls, "Movement after returning to size"
        bounds = controls["Save reading"]
        print("Checked", tag, scale, "offline" if offline else "connected", "Save", bounds, len(controls))
        report[tag] = dict(size=size, scale=scale, offline=offline, targets=controls)
    except AssertionError as err:
        print("Geometry failed", tag, str(err))
        issues.append([tag, str(err)])
    (out/"windows.json").write_text(json.dumps(dict(measurements=report, errors=issues), indent=1))

small, large = "640x1136", "720x1280"
verify("04-baseline", large)
for i, (offline, scale) in enumerate(((False,1), (False,2), (True,2), (True,1))):
    if i==2:
        check_control("disconnect", connected=False)
        shell("input keyevent 4")
        tap("Enter reading", True)
        find(status, action=True)
        find("54.")
    if i in (1,3):
        shell("settings put system font_scale", str(float(scale)))
        time.sleep(2)
    for n, size in enumerate((small, large, small, large)):
        shell("wm size", size)
        verify(f"{5+4*i+n:02d}", size, scale, offline)
assert len(seen)==4 and not issues, issues
assert len(report)==17
find("54.")
check_control("reconnect", connected=True)
print("Verified live resize, restored draft, 17 views, 2 font scales, online and offline")
