"""Check the real Android caret before and after End in a synthetic reported symptom."""
from pathlib import Path
setup, marker, _ = Path(__file__).with_name("android.py").read_text().partition('\nadb("reverse","tcp:8787","tcp:8787")')
assert marker
exec(compile(setup,"android.py","exec"))
assert os.getenv("GITHUB_ACTIONS")=="true" and package=="com.ductdelta.mobile.nativepreview"
assert adb("get-serialno").decode().strip().startswith("emulator-")
sdk=int(shell("getprop ro.build.version.sdk").strip())
assert sdk in (26,30,35,36)
adb("reverse","tcp:8787","tcp:8787")
shell("input keyevent KEYCODE_WAKEUP")
shell("wm dismiss-keyguard")
original=shell("settings get secure show_ime_with_hard_keyboard").strip()
print("IME setting",original,flush=True)
field="android.widget.EditText"
reported="Freezer temperature rising"
suffix=" fast"
expected=reported+suffix
use="Use reported issue"
outcomes=[]
def selection():
    dump=shell("dumpsys input_method")
    return sorted(set(re.findall(r"\bmCursorSelStart=(-?\d+)\s+mCursorSelEnd=(-?\d+)\b",dump)))
def focus():
    here=find(field,action=True)
    assert here.get("focused")=="true" and here.get("text")==reported
    return here
def exercise(label,wait):
    editor=find(field,action=True)
    assert editor.get("text")==reported
    tap_node(editor)
    path=[]
    def trace(*args):
        if wait:
            path.append(("tap",selection()))
        return shell(*args)
    move_to_end(lambda:find(field,action=True),trace,reported)
    if wait:
        for _ in range(4):
            where=selection()
            path.append(("end",where))
            if where==[(str(len(reported)),)*2]:
                break
            focus()
        print("Selection",label,path,flush=True)
    shell("input text","%sfast")
    time.sleep(.6)
    visible=keyboard_shown()
    after=selection()
    if visible:
        shell("input keyevent KEYCODE_BACK")
        wait_keyboard(False)
    result=find(field).get("text")
    ok=result==expected
    print("Edited",label,"length",len(result),"keyboard",visible,"caret",after,"exact",ok,flush=True)
    if not ok or label in ("00","10","20","30"):
        shot("issue-"+label)
    if not ok:
        print("Edit failure",label,repr(result),flush=True)
    outcomes.append((label,ok))
    if result!=reported:
        tap(use,True)
        find(use+"?")
        tap(use)
        assert find(field).get("text")==reported
def run():
    shell("am start -W -n",package+"/com.ductdelta.mobile.MainActivity")
    find("Send code")
    type_field("alex@example.test")
    tap("Send code",True)
    find("Verify & sign in",True)
    tap(field,True)
    shell("input text","123456")
    find("Your day")
    tap("Choose job",True)
    tap("WO-1050 · Grove Bakery",True)
    tap("Start diagnosis",True)
    find("Confirm the symptom",True)
    shot("before")
    for i in range(4):exercise("0"+str(i),False)
    for i in range(2):exercise("1"+str(i),True)
    shell("settings put secure show_ime_with_hard_keyboard 1")
    for i in range(4):exercise("2"+str(i),True)
    shell("settings put secure show_ime_with_hard_keyboard 0")
    for i in range(2):exercise("3"+str(i),True)
    print("KVM test",sdk,outcomes,flush=True)
    assert package not in adb("logcat","-b","crash","-d").decode(errors="replace")
    assert all(ok for label,ok in outcomes)
try:
    run()
except Exception:
    shot("failure")
    raise
finally:
    shell("settings delete secure show_ime_with_hard_keyboard" if original=="null" else "settings put secure show_ime_with_hard_keyboard "+original)

