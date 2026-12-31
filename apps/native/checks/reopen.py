"""Compare launches after a fresh install, data reset and display reconfiguration."""
from pathlib import Path

reference = Path(__file__).with_name("note_recovery.py").read_text()
exec(compile(reference[:reference.index("def run():")], "note_recovery.py", "exec"))
assert "1" in {shell("getprop " + p).strip() for p in ("ro.kernel.qemu", "ro.boot.qemu")}
assert package == "com.ductdelta.mobile.nativepreview" and system == 34


def record(tag):
    def related(s):
        return [line[:512] for line in s.splitlines() if package in line and
                not re.search(r"(?i)token|authorization|bearer", line)]

    events = related(shell("logcat -b events -d -t 500"))
    crash = related(shell("logcat -b crash -d -t 60"))
    lifecycle = [line[:300] for line in shell("dumpsys activity exit-info", package).splitlines()
                 if "reason=" in line or "timestamp=" in line or "status=" in line]
    foreground = [line[:300] for line in shell("dumpsys activity activities").splitlines()
                  if "ResumedActivity" in line or "topResumedActivity" in line]
    pid = shell("pidof", package, "|| true").strip()
    print(tag, pid, foreground[:1], lifecycle[:2], flush=True)
    (out / (tag + "-activity.log")).write_text("\n".join(
        [tag, pid, *foreground, *lifecycle, *events, *crash]))
    return bool(pid) and not crash and not any("am_crash" in line or "am_anr" in line for line in events)


def attempt(tag, clear, reframe):
    if reframe:
        shell("wm size reset")
        shell("wm density reset")
    if clear:
        assert "Success" in shell("pm clear", package)
    if reframe:
        shell("input keyevent KEYCODE_WAKEUP")
        shell("wm dismiss-keyguard")
        shell("wm size 720x1280")
        shell("wm density 320")
        shell("settings put secure show_ime_with_hard_keyboard 1")
    shell("am force-stop", package)
    began = time.monotonic()
    try:
        launch = shell("am start -W -n", activity)
        elapsed = time.monotonic() - began
        assert "Status: ok" in launch and "Error:" not in launch
        find("Send code")
    except Exception:
        record(tag)
        shot(tag + "-failed")
        raise
    assert record(tag)
    if tag.endswith("-0"):
        shot(tag)
    return dict(tag=tag, clear=clear, resize=reframe, elapsed=round(elapsed, 3), wait=launch.strip())


rows = []
for cycle in range(4):
    for key, clear, reframe in (("both", True, True), ("fresh", True, False),
                                ("stop", False, False), ("resize", False, True)):
        data = attempt(f"{key}-{cycle}", clear, reframe)
        rows.append(data)
        (out / "reopen.json").write_text(json.dumps(rows))
        print(data["tag"], data["elapsed"], flush=True)
assert len(rows) == 16
print("All 16 launches reached the email form. Longest", max(x["elapsed"] for x in rows))
