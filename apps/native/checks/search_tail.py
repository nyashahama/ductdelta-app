"""Show what a technician sees when two long job reports end with different codes."""
import os
import threading
from http.server import ThreadingHTTPServer
from pathlib import Path
from fixture import Handler, jobs

assert os.environ.get("GITHUB_ACTIONS") == "true"
source = Path(__file__).with_name("android.py").read_text()
exec(compile(source[:source.rindex('adb("reverse","tcp:8787"')], "android.py", "exec"))
assert "1" in {shell("getprop " + prop).strip() for prop in ("ro.kernel.qemu", "ro.boot.qemu")}
api = int(shell("getprop ro.build.version.sdk").strip())
assert api in (26, 35, 36)
start = "Fan cycles after a restart. " * 8
tails = ("East probe reads FL-003.20.", "West probe reads FL-003.21.")
for job, tail in zip(jobs[1:3], tails):
    job["reported_fault"] = start + tail


def capture(tag):
    time.sleep(0.7)
    nodes = screen()
    assert any(n.get("package") == package for n in nodes.iter("node"))
    for parent in list(nodes.iter()):
        for node in list(parent):
            if node.get("package") != package:
                parent.remove(node)
    nodes.set("density", shell("wm density").strip().split()[-1])
    nodes.set("font", shell("settings get system font_scale").strip())
    ET.ElementTree(nodes).write(out / (tag + ".xml"), encoding="utf-8")
    (out / (tag + ".png")).write_bytes(adb("exec-out", "screencap", "-p"))
    return [n.get("text", "") for n in nodes.iter("node")]


def compare(tag, size, scale, saved=False):
    shell("wm size", size)
    shell("wm density 320")
    shell("settings put system font_scale", scale)
    time.sleep(2)
    if tag == "regular":
        tap("Find a job")
    else:
        tap("Clear search")
        find("Search by site, address, work order, issue, make, model or serial.")
        tap("android.widget.EditText")
    wait_keyboard(True)
    shell("input text fl-003.")
    find("Saved jobs" if saved else "2 matches")
    wait_keyboard(True)
    capture(tag + "-editing")
    shell("input keyevent KEYCODE_BACK")
    wait_keyboard(False)
    width, height = map(int, size.split("x"))
    seen = set()
    for attempt in range(11):
        visible = capture(tag + "-" + str(attempt))
        seen.update(visible)
        if ({"WO-1050", "WO-1051"} <= {s.split(" · ")[0] for s in seen}
            and (set(tails) <= seen or start[:140] in seen and attempt >= 5)):
            break
        # Stop at the end of the list without relying on an exact measured row height.
        if attempt and visible == last:
            break
        last = visible
        shell("input swipe", width//2, int(height*.82), width//2, int(height*.39), 570)
    assert any("WO-1050" in s for s in seen) and any("WO-1051" in s for s in seen), sorted(seen)[:15]
    result = {
        "code": [s in seen for s in tails],
        "old": start[:140] in seen,
        "labels": sorted(s for s in seen if "probe" in s or "cycles" in s),
    }
    print(tag, result, flush=True)
    (out / (tag + ".json")).write_text(json.dumps(result))
    assert all(result["code"]) and not result["old"]


def exercise():
    adb("reverse", "tcp:8787", "tcp:8787")
    shell("input keyevent KEYCODE_WAKEUP")
    shell("wm dismiss-keyguard")
    shell("settings put secure show_ime_with_hard_keyboard 1")
    shell("pm clear", package)
    shell("am start -W -n", package + "/com.ductdelta.mobile.MainActivity")
    find("Send code")
    type_field("alex@example.test")
    tap("Send code", True)
    find("Verify & sign in")
    # Verification starts as soon as the final digit arrives. Back could
    # otherwise land on the newly opened Day screen.
    tap("android.widget.EditText")
    shell("input text", "123456")
    find("Your day")
    find("Civic Center")
    compare("regular", "840x1780", "1.0")
    compare("narrow", "640x1136", "1.5")
    adb("reverse", "--remove", "tcp:8787")
    compare("saved", "720x1280", "2.0", True)


with ThreadingHTTPServer(("127.0.0.1", 8787), Handler) as host:
    threading.Thread(target=host.serve_forever, daemon=True).start()
    try:
        exercise()
    except Exception:
        shot("failed")
        crash = shell("logcat -b crash -d -t 180")
        if package in crash:
            print("App present in crash buffer")
        print([s for s in shell("dumpsys activity activities").splitlines()
               if "ResumedActivity" in s or "topResumedActivity" in s][:2])
        raise
    finally:
        host.shutdown()
