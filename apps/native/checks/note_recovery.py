"""Repeat visit-note edits on a fresh Android 11 or 14 x86_64 emulator."""
from pathlib import Path

# Use exactly the selectors and waits from the native tour.
actions = Path(__file__).with_name("android.py").read_text()
setup, marker, _ = actions.partition('\nadb("reverse","tcp:8787","tcp:8787")')
assert marker
exec(compile(setup, "android.py", "exec"))
assert os.getenv("GITHUB_ACTIONS") == "true"
system=int(shell("getprop ro.build.version.sdk").strip())
assert system in (30,31,34)
# The help subcommand itself returns 255 on AOSP emulators.
menu = subprocess.run(["adb", "shell", "wm", "help"], capture_output=True, text=True, timeout=15)
commands = menu.stdout + menu.stderr
assert menu.returncode in (0, 255), menu
rotate = "wm set-user-rotation" if system==30 or "set-user-rotation" in commands else "wm user-rotation"
print("Rotation command", rotate, flush=True)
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
    windows = [line.strip()[:160] for line in shell("dumpsys window windows").splitlines()
        if any(k.lower() in line.lower() for k in ("imeInputTarget","imeControlTarget","InputMethodTarget","ImeLayeringTarget","mCurrentFocus","mImeTarget"))]
    print("Windows",label,windows[:6],flush=True)

def dismiss_input(label="after-rotation"):
    # Observe single-Back failures independently of process stability.
    time.sleep(0.6)
    wait_keyboard(True)
    if label[-1] in '2367':
        # The keyboard-dismiss button on this Pixel 4 in portrait.
        assert shell("wm size").strip().endswith("720x1280")
        assert shell("settings get secure navigation_mode").strip() in ("0","null")
        shell("input tap 211 1231")
    else:
        shell("input keyevent KEYCODE_BACK")
    samples=[]
    for i in range(25):
        samples.append(keyboard_shown())
        if len(samples)>6 and not any(samples[-7:]):
            break
        time.sleep(0.17)
    print("Back", label, samples, flush=True)
    if len(samples)<7 or any(samples[-7:]):
        back_issues.append(label)
        visibility(label)
        shot(f"after-back-{label}")
        if label in ("first-0","second-0"):
            print("IME after attempted dismissal",label,keyboard_shown(),flush=True)

def close_note(label):
    # The dialog must always offer its own exit. Check that it also
    # dismisses an IME that failed to stay closed after Back.
    tap("Close note")
    find("Diagnosis")
    try:
        wait_keyboard(False)
    except AssertionError:
        assert keyboard_shown() is True
        back_issues.append("closed-"+label)
        visibility("closed-"+label)
        shot("closed-"+label)
        print("Keyboard after Close",label,flush=True)
        shell("input keyevent KEYCODE_BACK")
        wait_keyboard(False)
        find("Diagnosis")

def soft_key():
    time.sleep(.65)
    assert shell("wm size").strip().endswith("720x1280")
    # E on the first letter row of this synthetic Pixel's Latin keyboard.
    shell("input tap 180 795")
    time.sleep(.3)

def search_control():
    tap("Find a job")
    for i in range(8):
        if i:
            tap("android.widget.EditText")
        wait_keyboard(True)
        if not i:
            visibility("search-open")
            shot("search-first")
        if i%2:
            soft_key()
        else:
            shell("input text","q")
        print("Search input",i,find("android.widget.EditText").get("text"),flush=True)
        dismiss_input(f"activity-{i}")
        if keyboard_shown():
            shell("input keyevent KEYCODE_BACK")
            wait_keyboard(False)
    tap("Back")
    find("Your day")
    print("Activity control",back_issues,flush=True)

def rotate_typing(value, round):
    # Leave the IME up while changing orientation. Type again without
    # re-focusing the note, and verify the insertion point and the two exits.
    for direction, suffix in [(1,"x"),(0,"y")]:
        shell(rotate + " lock", direction)
        time.sleep(1.8)
        label=f"live-{round}-{direction}"
        current=find(value)
        shot(label)
        print("Turn",label,"focus",current.get("focused"),"IME",keyboard_shown(),flush=True)
        assert current.get("focused") == "true", current.attrib
        wait_keyboard(True)
        find("Close note", action=True)
        labels = {n.get(k) for n in app_nodes(find("Close note", snapshot=True))
                  for k in ("text", "content-desc")}
        if "Save for team" in labels:
            find("Save for team", action=True)
        else:
            find("Team note")
            find("Save note", action=True)
        shell("input text",suffix)
        value+=suffix
        find(value)
    return value

def run():
    start()
    find("Send code")
    type_field("alex@example.test")
    tap("Send code", True)
    find("Verify & sign in", True)
    tap("android.widget.EditText", True)
    shell("input text","123456")
    find("Your day")
    search_control()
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
        find("Close note")
        if text:
            assert find(text).get("focused") == "true"
        wait_keyboard(True)
        shell("input text","Intake" if not text else str(cycle))
        text += "Intake" if not text else str(cycle)
        find(text)
        if cycle == 0:
            visibility("first-open")
            shot("with-keyboard")
        if cycle in (1,6):
            text=rotate_typing(text,cycle)
        dismiss_input(f"first-{cycle}")
        if cycle in (0,4,7) and f"first-{cycle}" not in back_issues:
            shell(rotate+" lock 1")
            time.sleep(1)
            find(text)
            shell(rotate+" lock 0")
            time.sleep(1)
            find(text)
            reopened = keyboard_shown()
            print("Keyboard after two turns",cycle,reopened,flush=True)
            if reopened and f"first-{cycle}" not in back_issues:
                back_issues.append(f"turned-{cycle}")
        close_note(f"first-{cycle}")
        if cycle % 2:
            tap("Note")
        else:
            tap("More actions")
            tap("Add note")
        assert find(text).get("focused") == "true"
        wait_keyboard(True)
        soft_key()
        next_text=find("android.widget.EditText").get("text")
        print("Keyboard added",repr(next_text),flush=True)
        assert next_text.startswith(text) and next_text[len(text):].lower()=="e", (text,next_text)
        text = next_text
        find(text)
        dismiss_input(f"second-{cycle}")
        if cycle in (0,7):
            shot(f"note-{cycle}")
        close_note(f"second-{cycle}")
        if cycle in (0,5,7):
            if cycle == 5:
                tap("Skip or report a concern",True)
                find("Why can’t you do this check?",True)
                tap("Report a concern",True)
                find("Unsafe suggestion",True,action=True)
                before=find("Unsafe suggestion").get("bounds")
                shot("before-note")
            tap("Note")
            assert find(text).get("focused") == "true"
            wait_keyboard(True)
            nodes=app_nodes(list(screen().iter("node")))
            labels={n.get(k) for n in nodes for k in ["text","content-desc"]}
            assert "Close note" in labels and not labels.intersection({"Diagnosis","More actions","Unsafe suggestion"}),labels
            close_note(f"direct-{cycle}")
            if cycle == 5:
                wait_keyboard(False)
                time.sleep(1)
                after=find("Unsafe suggestion").get("bounds")
                shot("after-note")
                print("Preserved concern and scroll position",before,after,flush=True)
                assert before == after
            print("Close with keyboard up", cycle,flush=True)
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
    print("Preview PID at exception",shell("pidof",package).strip(),flush=True)
    crashes=adb("logcat","-b","crash","-d").decode(errors="replace")
    print("Crash during keyboard trial",package in crashes,flush=True)
    shot("failure")
    for line in shell("dumpsys input_method").splitlines():
        if any(k in line for k in ("mInputShown=", "mShowRequested=", "mDecorViewVisible=", "mWindowVisible=", "mIsInputViewShown=", "mImeWindowVis=")):
            print("IME", line.strip()[:260])
    events = adb("logcat","-d","-t","120","InputMethodManager:I","InputMethodService:I","*:S").decode(errors="replace")
    print(events[-1100:])
    raise
finally:
    print(adb("logcat","-d","DuctIme:I","*:S").decode(errors="replace")[-11000:])
    shell(rotate+" free")
    shell("wm size reset")
    shell("wm density reset")
    shell("settings put system font_scale 1.0")
