"""Interrupt continuous typing without sending an app background event first."""
from pathlib import Path

previous = Path(__file__).with_name("note_recovery.py").read_text()
exec(compile(previous[:previous.index("def run():")], "note_recovery.py", "exec"))
assert "1" in {shell("getprop " + prop).strip() for prop in ("ro.kernel.qemu", "ro.boot.qemu")}
assert package == "com.ductdelta.mobile.nativepreview"


def send(letter):
    assert letter in "abcdefghijklmnopqrstuvwxyz" and len(letter)==1
    result = adb("emu", "event", "text", letter)
    assert b"OK" in result, result


def typing():
    stream = "airflowtest" * 6
    began = time.monotonic()
    previous = began
    gaps = []
    for i, letter in enumerate(stream):
        now = time.monotonic()
        gaps.append(now - previous)
        previous = now
        send(letter)
        wait = began + (i + 1) * 0.082 - time.monotonic()
        if wait > 0:
            time.sleep(wait)
    return stream, previous - began, max(gaps)


def entered():
    nodes = find("Visit note", snapshot=True)
    values = [n.get("text") for n in app_nodes(nodes)
              if n.get("class") == "android.widget.EditText" and n.get("focused") == "true"]
    assert len(values)==1, [(n.get("text"), n.get("class"), n.get("focused")) for n in app_nodes(nodes)]
    return values[0]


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
    find("Visit note")
    wait_keyboard(True)
    shell("input text Vent")
    find("Vent")
    send("x")
    find("Ventx")
    assert entered()=="Ventx"
    shot("01-ready")
    stream, duration, gap = typing()
    shell("am force-stop", package)
    print("Interrupted", len(stream), "characters after", round(duration, 3), "seconds. Maximum gap", round(gap, 3))
    assert not shell("pidof", package, "|| true").strip()
    shell("am start -W -n", activity)
    find("Resume reading", True)
    open_visit()
    tap("Note")
    find("Visit note")
    wait_keyboard(True)
    saved = entered()
    shot("02-after-restart")
    print("Recovered", len(saved)-5, "characters beyond Ventx.", repr(saved))
    assert saved.startswith("Ventx") and ("Ventx" + stream).startswith(saved)
    # Repeat with a pause as a control. All 66 physical-key events must reach the same editor.
    control, elapsed, gap2 = typing()
    time.sleep(0.65)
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
    assert gap < .25 and gap2 < .25
    verify_process(shell("pidof", package).strip())
    # Observing the existing behavior before applying the new deadline.
    print("Baseline captured.")


try:
    check()
except Exception:
    shot("failed-stream")
    raise
finally:
    shell("wm size reset")
    shell("wm density reset")
