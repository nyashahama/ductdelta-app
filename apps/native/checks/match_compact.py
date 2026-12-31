"""Confirm a same-name, wrong-site match on a small enlarged Android screen."""
import os
from pathlib import Path

import upgrade

assert os.environ.get("GITHUB_ACTIONS") == "true"
source = Path(__file__).with_name("android.py").read_text()
exec(compile(source[:source.rindex('adb("reverse","tcp:8787"')], "android.py", "exec"))
assert package == "com.ductdelta.mobile.nativepreview"
assert "1" in {shell("getprop " + prop).strip() for prop in ("ro.kernel.qemu", "ro.boot.qemu")}
assert int(shell("getprop ro.build.version.sdk")) in (35, 36)
activity = package + "/com.ductdelta.mobile.MainActivity"
names = ("Go back", "Use existing unit")
different = "The site and model differ from your entry."


def snapshot(label, tree=None):
    if tree is None:
        tree = screen()
    (out/(label+".xml")).write_bytes(ET.tostring(tree))
    shot(label)
    return list(tree.iter("node"))


def scroll():
    shell("input swipe 320 820 320 440 480")
    time.sleep(0.45)


def button(label):
    # Stop at a complete target, including at the edge of a scrolling pane.
    for _ in range(24):
        tree = screen()
        controls = touch_targets(list(tree.iter("node")), 320, (label,))
        if label in controls:
            return controls[label]
        scroll()
    raise AssertionError("No full target: " + label)


def links_sent():
    return len(re.findall(r"POST /v1/sync\b", Path("fixture.log").read_text()))


def examine():
    # The microphone walkthrough leaves the signed-in preview on a clean queue.
    shell("am force-stop",package)
    upgrade.install()
    shell("am start -W -n",activity)
    tap("Review earlier work",True)
    find("Move and sync",True)
    tap("Move and sync")
    find("Move and sync?")
    tap("Move and sync")
    find("Reported issue\nEarlier compressor note",True)
    tap("Review visit photo",True)
    find("Open full image",True,action=True)
    tap("Try again",True)
    width,height = map(int,re.findall(r"(\d+)x(\d+)",shell("wm size"))[-1])
    for _ in range(3):
        shell("input swipe",width//2,height//3,width//2,height*3//4,380)
    find("4 need attention")
    shell("am force-stop",package)
    shell("wm size 640x1136")
    shell("wm density 320")
    shell("settings put system font_scale 2.0")
    time.sleep(2)
    shell("am start -W -n",activity)
    tap("4 need attention",True)
    tap("Review latest job",True)
    tap("Review matching unit",True)
    find("310 Market Street",True)
    find("312 Market Street",True)
    find("Different model. Check the nameplate before continuing.",True)
    snapshot("08-different")
    find("Repair to review".upper(),True)
    find("Loose bracket",True,contains=True)
    find("BR-10",True,contains=True)
    button(names[1])
    snapshot("09-repair")
    previous = links_sent()
    assert previous > 0, "No sync observed while importing earlier work"
    tap(names[1])
    find(names[1]+"?")
    find(different,contains=True)
    find("312 Market Street",contains=True)
    find("S/N T-7021",contains=True)
    find("The report will stay in Drafts for review.",contains=True)
    snapshot("10-confirm")
    received = {}
    for n in range(11):
        tree = screen()
        targets = touch_targets(list(tree.iter("node")), 320, names)
        if targets or not n:
            snapshot("11-controls-"+str(n),tree)
        for name,rect in targets.items():
            x,y,r,b = rect
            assert 0 <= x < r <= 640 and 48 <= y < b <= 1040,rect
            received[name] = rect
        if len(targets) == 2:
            a,b = (targets[name] for name in names)
            assert max(b[0]-a[2],a[0]-b[2],b[1]-a[3],a[1]-b[3])>=16,targets
            break
        scroll()
    else:
        raise AssertionError(("Incomplete choices", received))
    assert n == 0, "The site difference and both actions must be visible at first presentation"
    for _ in range(3):
        shell("input swipe 320 654 320 130 420")
        time.sleep(0.7)
    second = snapshot("11-scrolled")
    assert touch_targets(second, 320, names) == targets
    find("The report will stay in Drafts for review.",contains=True)
    tap(names[0])
    find(names[1],action=True)
    nodes = snapshot("12-cancelled")
    assert not any(n.get("text")==names[1]+"?" for n in nodes)
    assert links_sent() == previous
    # Discard the UI state. The queued report must still be there after relaunch.
    shell("am force-stop",package)
    shell("am start -W -n", activity)
    tap("4 need attention",True)
    tap("Review latest job",True)
    tap("Review matching unit",True)
    find("310 Market Street",True)
    find("312 Market Street",True)
    find("Different model. Check the nameplate before continuing.",True)
    find("Repair to review".upper(),True)
    find("Fan rattles",True,contains=True)
    find("Loose bracket",True,contains=True)
    find("Replaced bracket",True,contains=True)
    find("Fan runs quietly",True,contains=True)
    find("BR-10",True,contains=True)
    button(names[1])
    snapshot("13-restored")
    assert links_sent() == previous
    (out/"confirmation.json").write_text(json.dumps({
        "api": int(shell("getprop ro.build.version.sdk")),
        "density": shell("wm density").strip(), "size":shell("wm size").strip(),
        "scale":float(shell("settings get system font_scale")), "controls":targets,
        "sync_before": previous, "sync_after": links_sent(), "repair_after_restart":True}))
    print("Cancellation retained the job, part and repair through restart",targets)


try:
    examine()
except Exception:
    snapshot("failed-unit")
    raise
finally:
    shell("wm size reset")
    shell("wm density reset")
    shell("settings put system font_scale 1.0")
