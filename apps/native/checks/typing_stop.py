"""Interrupt continuous typing without sending an app background event first."""
from pathlib import Path

previous = Path(__file__).with_name("note_recovery.py").read_text()
exec(compile(previous[:previous.index("def run():")], "note_recovery.py", "exec"))
assert "1" in {shell("getprop " + prop).strip() for prop in ("ro.kernel.qemu", "ro.boot.qemu")}
assert package == "com.ductdelta.mobile.nativepreview"


def send(letter):
    assert letter in "abcdefghijklmnopqrstuvwxyz" and len(letter)==1
    shell("input text", letter)


def typing(interrupt):
    stream = "airflowtest" * 6
    if system == 34:
        # Use exactly the driver and pacing that reproduced the old loss on API 34.
        began = previous = time.monotonic()
        gaps = []
        for letter in stream:
            now = time.monotonic()
            gaps.append(now - previous)
            previous = now
            send(letter)
            wait = now + 0.082 - time.monotonic()
            if wait > 0:
                time.sleep(wait)
        if interrupt:
            shell("am force-stop", package)
        tail = time.monotonic() - previous
        print("Final event to stop or return", round(tail,3))
        return stream, previous - began, max(max(gaps),tail)
    assert system == 30
    output = shell("am instrument -w -e interrupt", "yes" if interrupt else "no",
                   "com.ductdelta.check.typing/.Typing")
    print(output.strip())
    result = re.search(r"metrics=(\d+)/(\d+)/(\d+)", output)
    assert result and "INSTRUMENTATION_CODE: -1" in output, output
    duration, gap, tail = [int(value) / 1000 for value in result.groups()]
    print("Final event to stop or return", tail)
    return stream, duration, max(gap,tail)


def entered():
    nodes = find("Close note", snapshot=True)
    values = [n.get("text") for n in app_nodes(nodes)
              if n.get("class") == "android.widget.EditText" and n.get("focused") == "true"]
    assert len(values)==1, [(n.get("text"), n.get("class"), n.get("focused")) for n in app_nodes(nodes)]
    return values[0]


def begin_sample():
    shell("logcat -c")
    shell("dumpsys gfxinfo", package, "reset")


def timing(kind):
    logs = shell("logcat -d -s DraftTiming:I")
    writes = [int(n) for n in re.findall(r"write us=(\d+) saved=true", logs)]
    print("Local", kind, "saves", len(writes), "us", writes)
    print("Local stages",kind, [s.split("persist stages ")[1] for s in logs.splitlines() if "persist stages " in s])
    assert writes and "saved=false" not in logs
    if kind == "paused":
        graphics = shell("dumpsys gfxinfo", package, "framestats")
        (out/"frames.txt").write_text(graphics)
        for line in graphics.splitlines():
            if any(t in line for t in ("otal frames", "Janky frames", "percentile", "Slow UI thread")):
                print(line[:120])


def check():
    start()
    find("Send code")
    type_field("alex@example.test")
    tap("Send code", True)
    find("Verify & sign in", True)
    tap("android.widget.EditText", True)
    shell("input text", "123456")
    find("Your day")
    tap("Continue visit", True)
    tap("Enter reading", True)
    tap("5")
    tap("4")
    tap(".")
    find("54.")
    tap("Back")
    tap("Note")
    find("Close note")
    wait_keyboard(True)
    shell("input text Vent")
    find("Vent")
    send("x")
    find("Ventx")
    assert entered()=="Ventx"
    shot("01-ready")
    begin_sample()
    stream, duration, gap = typing(True)
    print("Interrupted", len(stream), "characters after", round(duration, 3), "seconds. Maximum gap", round(gap, 3))
    assert not shell("pidof", package, "|| true").strip()
    timing("interrupted")
    shell("am start -W -n", activity)
    find("Resume reading", True)
    open_visit()
    tap("Note")
    find("Close note")
    wait_keyboard(True)
    saved = entered()
    shot("02-after-restart")
    print("Recovered", len(saved)-5, "characters beyond Ventx.", repr(saved))
    assert saved.startswith("Ventx") and ("Ventx" + stream).startswith(saved)
    # Repeat with a pause as a control. All 66 physical-key events must reach the same editor.
    begin_sample()
    control, elapsed, gap2 = typing(False)
    time.sleep(0.65)
    timing("paused")
    assert saved + control == entered()
    print("Live control", len(control), "characters. Maximum gap", round(gap2,3))
    start()
    find("Resume reading", True)
    resume()
    tap("Back")
    find("Resume reading", True)
    open_visit()
    tap("Note")
    wait_keyboard(True)
    assert saved + control == entered()
    shot("03-recovered-control")
    print("Both drafts restored after a pause. Reading 54. did not change.")
    assert gap < .25 and gap2 < .25, (gap, gap2)
    verify_process(shell("pidof", package).strip())
    assert duration >= 4 and len(saved) > 5, (duration, saved)
    print("Recovered a checkpoint during uninterrupted typing.")


try:
    check()
except Exception:
    shot("failed-stream")
    raise
finally:
    shell("wm size reset")
    shell("wm density reset")
