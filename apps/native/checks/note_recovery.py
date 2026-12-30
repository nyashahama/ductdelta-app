"""Repeat visit-note edits on a fresh Android 11 x86_64 emulator."""
from pathlib import Path

# Use exactly the selectors and waits from the native tour.
actions = Path(__file__).with_name("android.py").read_text()
setup, marker, _ = actions.partition('\nadb("reverse","tcp:8787","tcp:8787")')
assert marker
exec(compile(setup, "android.py", "exec"))
assert os.getenv("GITHUB_ACTIONS") == "true"
assert shell("getprop ro.build.version.sdk").strip() == "30"
assert shell("getprop ro.product.cpu.abi").strip() == "x86_64"
assert package == "com.ductdelta.mobile.nativepreview"
print("Device", shell("getprop ro.build.fingerprint").strip(), flush=True)
adb("reverse", "tcp:8787", "tcp:8787")
shell("input keyevent KEYCODE_WAKEUP")
shell("wm dismiss-keyguard")
shell("wm size 720x1280")
shell("wm density 320")
shell("settings put secure show_ime_with_hard_keyboard 1")
activity = package + "/com.ductdelta.mobile.MainActivity"

def start():
    shell("am force-stop", package)
    shell("am start -W -n", activity)

def verify_process(pid):
    assert pid == shell("pidof", package).strip() and pid
    crashes=adb("logcat","-b","crash","-d").decode(errors="replace")
    assert package not in crashes, "Crash recorded during trial"

def open_visit():
    tap("Step 1 · Check supply air temperature")
    find("Diagnosis")

def resume():
    tap("Resume reading", True)
    find("54.")

back_issues=[]
def visibility(label):
    state=shell("dumpsys input_method")
    summary=[line.strip()[:170] for line in state.splitlines() if any(k in line for k in (
        "mShowRequested=", "mCurFocusedWindow=", "mCurId=", "mDecorViewVisible=", "mIsInputViewShown="))]
    print("Visibility",label,summary,flush=True)

def dismiss_input(label="after-rotation"):
    # Observe single-Back failures independently of process stability.
    time.sleep(0.6)
    wait_keyboard(True)
    shell("input keyevent KEYCODE_BACK")
    samples=[]
    for i in range(14):
        samples.append(keyboard_shown())
        if len(samples)>3 and not any(samples[-4:]):
            break
        time.sleep(0.17)
    print("Back", label, samples, flush=True)
    if samples[-1]:
        back_issues.append(label)
        visibility(label)
        shot(f"after-back-{label}")
        shell("input keyevent KEYCODE_BACK")
        time.sleep(1.5)
        print("Second Back",label,keyboard_shown(),flush=True)
        if keyboard_shown():
            # System UI's three-button keyboard dismiss icon.
            bars=[n for n in screen().iter("node") if n.get("package")=="com.android.systemui" and n.get("resource-id","").endswith(":id/back")]
            print("Bar controls",[(n.get("content-desc"),n.get("bounds")) for n in bars],flush=True)
            if len(bars)==1:
                tap_node(bars[0])
    wait_keyboard(False)

def close_note():
    if keyboard_shown():
        dismiss_input()
    tap("Close note")
    find("Diagnosis")

def run():
    start()
    find("Send code")
    type_field("alex@example.test")
    tap("Send code", True)
    find("Verify & sign in", True)
    tap("android.widget.EditText", True)
    shell("input text","123456")
    find("Your day")
    tap("Continue visit",True)
    tap("Enter reading",True)
    find("Save reading")
    for d in "54.":
        tap(d)
    find("54.")
    time.sleep(1)
    text = ""
    for cycle in range(8):
        start()
        find("Resume reading",True)
        pid=shell("pidof",package).strip()
        resume()
        if cycle in (0, 3, 6):
            shell("settings put system font_scale 2.0")
            for height in (1184,1368):
                shell("wm size", f"720x{height}")
                time.sleep(1)
                find("54.")
            shell("settings put system font_scale 1.0")
            shell("wm size 720x1280")
            time.sleep(1)
            find("54.")
        tap("Back")
        find("Resume reading",True)
        open_visit()
        tap("Note")
        find("Visit note")
        if text:
            assert find(text).get("focused") == "true"
        wait_keyboard(True)
        shell("input text","Intake" if not text else str(cycle))
        text += "Intake" if not text else str(cycle)
        find(text)
        dismiss_input(f"first-{cycle}")
        if cycle in (0,4,7):
            shell("wm set-user-rotation lock 1")
            time.sleep(1)
            find(text)
            shell("wm set-user-rotation lock 0")
            time.sleep(1)
            find(text)
        close_note()
        if cycle % 2:
            tap("Note")
        else:
            tap("More actions")
            tap("Add note")
        assert find(text).get("focused") == "true"
        wait_keyboard(True)
        shell("input text", "%sclear" if cycle<4 else "x")
        text += " clear" if cycle<4 else "x"
        find(text)
        dismiss_input(f"second-{cycle}")
        if cycle in (0,7):
            shot(f"note-{cycle}")
        close_note()
        tap("Back")
        resume()
        verify_process(pid)
        print("Cold cycle",cycle+1,"opened twice and kept",repr(text),"and 54.",flush=True)
    start()
    find("Resume reading", True)
    open_visit()
    tap("Note")
    assert find(text).get("focused")=="true"
    verify_process(shell("pidof",package).strip())
    print("Recovered both drafts. No application crash recorded.", flush=True)
    assert not back_issues, ("Repeated Back required", back_issues)

try:
    run()
except Exception:
    shot("failure")
    for line in shell("dumpsys input_method").splitlines():
        if any(k in line for k in ("mInputShown=", "mShowRequested=", "mDecorViewVisible=", "mWindowVisible=", "mIsInputViewShown=", "mImeWindowVis=")):
            print("IME", line.strip()[:260])
    events = adb("logcat","-d","-t","120","InputMethodManager:I","InputMethodService:I","*:S").decode(errors="replace")
    print(events[-1100:])
    raise
finally:
    shell("wm set-user-rotation free")
    shell("wm size reset")
    shell("wm density reset")
    shell("settings put system font_scale 1.0")
