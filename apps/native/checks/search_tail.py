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


def trace(tag):
    import re
    # This is a new, disposable emulator. Only collect our own app's diagnostics.
    def sanitize(s):
        return re.sub(r"(?i)(authorization|token|bearer)\S*.+", "[redacted]", s)[:1000]
    crash = shell("logcat -b crash -d -t 180")
    lines = crash.splitlines()
    if package in crash:
        (out / (tag + "-crash.log")).write_text("\n".join(sanitize(s) for s in lines))
        for s in lines:
            if any(x in s for x in ("Exception", "Error", package, "FATAL", "Caused by:")):
                print(tag, sanitize(s), flush=True)
    events = shell("logcat -b events -d -t 450")
    our_events = [sanitize(s) for s in events.splitlines() if package in s]
    state = shell("dumpsys activity exit-info " + package)
    report = [sanitize(s) for s in state.splitlines() if any(k in s for k in ("exit-info", "reason", "status=", "description=", "timestamp="))]
    resumed = [sanitize(s) for s in shell("dumpsys activity activities").splitlines()
               if "ResumedActivity" in s or "topResumedActivity" in s]
    print(tag, resumed[:2], report[:6], flush=True)
    (out / (tag + "-process.log")).write_text("\n".join(resumed + report + our_events))
    return package not in crash and not any("am_crash" in s for s in our_events)


def exercise():
    adb("reverse", "tcp:8787", "tcp:8787")
    shell("input keyevent KEYCODE_WAKEUP")
    shell("wm dismiss-keyguard")
    shell("settings put secure show_ime_with_hard_keyboard 1")
    results = []
    for cycle in range(10):
        tag = f"start-{cycle:02d}"
        dismiss = cycle % 2 == 0
        info = {"cycle": cycle, "dismiss": dismiss}
        shell("pm clear", package)
        shell("logcat -b crash -b events -c")
        shell("am start -W -n", package + "/com.ductdelta.mobile.MainActivity")
        launched = shell("pidof", package).strip()
        assert launched
        find("Send code")
        type_field("alex@example.test")
        tap("Send code", True)
        find("Verify & sign in")
        editor = find("android.widget.EditText", action=True)
        tap_node(editor)
        wait_keyboard(True)
        # Test the effect of an actual Back, independent of how fast the
        # keyboard hides on this runner. Both arms observe the same state.
        sent_at = time.monotonic()
        shell("input text", "123456")
        typed = time.monotonic()
        info["input_s"] = round(typed - sent_at, 3)
        info["first"] = keyboard_shown()
        info["delay"] = (0.12, 0.35, 0.6, 0.6, 1.1)[cycle // 2]
        time.sleep(max(0, typed + info["delay"] - time.monotonic()))
        info["ime"] = keyboard_shown()
        info["sent"] = dismiss
        info["elapsed_s"] = round(time.monotonic() - typed, 3)
        if info["sent"]:
            shell("input keyevent KEYCODE_BACK")
        wait_keyboard(False)
        time.sleep(1.5)
        top = [s for s in shell("dumpsys activity activities").splitlines()
               if "ResumedActivity" in s or "topResumedActivity" in s]
        info["launcher"] = any("launcher" in s.lower() and package not in s for s in top)
        info["sameProcess"] = shell("pidof", package).strip() == launched
        print(tag, info, flush=True)
        assert trace(tag)
        assert info["sameProcess"]
        if info["launcher"]:
            shot(tag + "-away")
            assert info["sent"]
            shell("am start -W -n", package + "/com.ductdelta.mobile.MainActivity")
        find("Your day")
        find("Civic Center")
        find("Find a job", action=True)
        capture(tag)
        assert shell("pidof", package).strip() == launched
        results.append(info)
        (out / "compare-back.json").write_text(json.dumps(results))
    assert len(results) == 10
    compare("regular", "840x1780", "1.0")
    compare("narrow", "640x1136", "1.5")
    adb("reverse", "--remove", "tcp:8787")
    compare("saved", "720x1280", "2.0", True)


with ThreadingHTTPServer(("127.0.0.1", 8787), Handler) as host:
    threading.Thread(target=host.serve_forever, daemon=True).start()
    try:
        exercise()
    except Exception:
        trace("end")
        shot("failed")
        raise
    finally:
        host.shutdown()
