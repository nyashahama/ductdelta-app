"""Exercise #94 on a new CI emulator using the same APK and UI as the combined branch."""
from contextlib import contextmanager
from pathlib import Path
actions=Path(__file__).with_name('android.py').read_text()
setup,marker,_=actions.partition('\nadb("reverse","tcp:8787","tcp:8787")')
assert marker
exec(compile(setup,"android.py","exec"))
assert os.environ.get("GITHUB_ACTIONS")=="true"
assert package=="com.ductdelta.mobile.nativepreview"
assert shell("getprop ro.build.version.sdk").strip()=="35"
assert shell("getprop ro.product.cpu.abi").strip()=="x86_64"
assert shell("getprop ro.kernel.qemu").strip()=="1"
assert not any(Path("android-shots").iterdir())
adb("reverse","tcp:8787","tcp:8787")
shell("input keyevent KEYCODE_WAKEUP")
shell("wm dismiss-keyguard")
shell("wm size 720x1280")
shell("wm density 320")
shell("settings put secure show_ime_with_hard_keyboard 1")
component=package+"/com.ductdelta.mobile.MainActivity"
retry="Retry saving draft"
warning="Couldn't save this draft. Free some space and try again."

@contextmanager
def cannot_save():
    # On this fresh debuggable app only, temporarily prevent the journal
    # from creating a new atomic file. Retain read access to the old one.
    # Use Android's own debug run-as under the test app's UID.
    def debug(*args):
        return shell("run-as",package,*args).strip()
    assert debug("pwd") in ("/data/data/"+package,"/data/user/0/"+package)
    folders=debug("find","no_backup","-type","d").splitlines()
    locations=[d for d in folders if re.fullmatch(r"no_backup/[a-f0-9]{64}",d)]
    assert len(locations)==1, len(locations)
    directory=locations[0]
    mode=debug("stat","-c","%a",directory)
    assert re.fullmatch(r"[0-7]{3,4}",mode) and int(mode,8)&0o200
    restricted=format(int(mode,8)&~0o222,"o")
    try:
        debug("chmod",restricted,directory)
        assert debug("stat","-c","%a",directory)==restricted
        print("Test journal read-only",flush=True)
        yield
    finally:
        debug("chmod",mode,directory)
        assert debug("stat","-c","%a",directory)==mode
        print("Journal original mode restored",flush=True)

def start():
    shell("am force-stop",package)
    shell("am start -W -n",component)

def visit():
    find("Resume reading",True)
    tap("Step 1 · Check supply air temperature")
    find("Diagnosis")

def editor(text=""):
    tap("Note")
    find("Visit note")
    wait_keyboard(True)
    if text: assert find(text).get("focused")=="true"

def hide():
    if keyboard_shown():
        shell("input keyevent KEYCODE_BACK")
    wait_keyboard(False)

def close():
    tap("Close note")
    find("Diagnosis")
    wait_keyboard(False)

original_rotation=shell("wm user-rotation").strip()

def run():
    start()
    find("Send code")
    type_field("alex@example.test")
    tap("Send code",True)
    find("Verify & sign in",True)
    tap("android.widget.EditText",True)
    shell("input text","123456")
    find("Your day")
    tap("Continue visit",True)
    tap("Enter reading",True)
    find("Save reading")
    for d in "54.":tap(d)
    find("54.")
    tap("Back")
    find("Diagnosis")
    start_visit_note()
    shell("wm size 720x1280")
    shell("wm density 320")
    time.sleep(2)
    find("Diagnosis")
    editor("Vent")
    with cannot_save():
        shell("input text","%sclear")
        find("Vent clear")
        time.sleep(1)
        def geometry(label):
            wait_keyboard(True)
            time.sleep(1)
            nodes=app_nodes(list(screen().iter("node")))
            button=lambda rows:[n.get("bounds") for n in rows if n.get("clickable")=="true"]
            for _ in range(4):
                again=app_nodes(list(screen().iter("node")))
                if button(nodes)==button(again):break
                print("Action moving",label,button(nodes),button(again),flush=True)
                nodes=again
            else:raise AssertionError("Unsettled action")
            print("Controls",label,[(n.get("class").split(".")[-1],n.get("text")[:16],n.get("content-desc")[:16],n.get("bounds")) for n in nodes if n.get("text") or n.get("content-desc") or n.get("clickable")=="true"],flush=True)
            print("IME bounds", [s[:152] for s in shell("dumpsys window displays").splitlines() if "type=ime " in s][:2],flush=True)
            shot(label)
            if label.endswith("-1"):
                frame=re.search(r"type=ime frame=\[\d+,(\d+)\][^\n]* visible=true", shell("dumpsys window displays"))
                assert frame
                actions = [tuple(map(int,re.findall(r"\d+",n.get("bounds")))) for n in nodes if n.get("clickable")=="true"]
                if len(actions)!=3 or not all(x1-x>=96 and y1-y>=96 and y>=48 and y1<=int(frame[1]) for x,y,x1,y1 in actions):
                    missing.append((label,actions,frame[1]))
        geometry("01-draft-keyboard")
        target=form_action(retry,"Vent clear")
        tap_node(target)
        find("Vent clear")
        find(retry,action=True)
        wait_keyboard(False)
        hide()
        find(warning)
        find(retry,action=True)
        shot("02-no-space")
        tap(retry)
        find("Vent clear")
        find(retry,action=True)
        close()
        find(retry,action=True)
        shot("03-visit-warning")
        tap("Back")
        find("Draft not saved")
        find("Leave without saving",action=True)
        shot("04-draft-choice")
        tap("Keep editing")
        find("Diagnosis")
        editor("Vent clear")
        hide()
        find(retry,action=True)
    tap(retry)
    find("Save note",action=True)
    find("Vent clear")
    shot("05-local-retry")
    close()
    tap("Back")
    find("Resume reading",True)
    start()
    visit()
    editor("Vent clear")
    with cannot_save():
        shell("input text","%slater%sand%skeep%sa%slittle%sroom%sfor%sthe%sair%sfilter%sunder%sthe%spanel")
        find("Vent clear later and keep a little room for the air filter under the panel")
        time.sleep(.8)
        geometry("11-draft-keyboard-long")
        shell("wm size 640x1136")
        time.sleep(1)
        geometry("12-draft-keyboard-compact")
        shell("settings put system font_scale 2.0")
        time.sleep(2)
        geometry("13-larger")
        shell("input text","%snow")
        time.sleep(.7)
        geometry("14-larger-edited")
        for direction in (1, 0):
            shell("wm user-rotation lock", str(direction))
            time.sleep(2)
            geometry("25-retry-" + str(direction))
            if direction == 1:
                find(retry,action=True)
                find("Close note",action=True)
        shell("settings put system font_scale 1.0")
        shell("wm size 720x1280")
        time.sleep(1.5)
        hide()
        find(retry,action=True)
        close()
        tap("Back")
        find("Draft not saved")
        tap("Leave without saving")
        find("Resume reading",True)
    start()
    visit()
    editor("Vent clear")
    hide()
    shot("06-earlier-copy")
    close()
    tap("Back")
    tap("Resume reading",True)
    find("54.")
    shot("07-separate-reading")
    tap("Back")
    visit()
    shell("wm size 640x1136")
    shell("settings put system font_scale 2.0")
    time.sleep(2)
    editor("Vent clear")
    shell("input text","%snow%sand%skeep%sa%slittle%sroom%sfor%sthe%spanel")
    time.sleep(.9)
    geometry("15-regular-save")
    for direction in (1, 0):
        shell("wm user-rotation lock", str(direction))
        time.sleep(2)
        geometry("26-save-" + str(direction))
    close()
    tap("Note")
    find("Visit note")
    wait_keyboard(True)
    geometry("16-regular-reopened")
    for _ in range(3): shell("input keyevent KEYCODE_DPAD_LEFT")
    shot("21-mid-word")
    shell("settings put system font_scale 1.5")
    time.sleep(2)
    wait_keyboard(True)
    geometry("19-regular-rescaled")
    shell("settings put system font_scale 2.0")
    time.sleep(2)
    wait_keyboard(True)
    shell("input text","x")
    find("Vent clear now and keep a little room for the paxnel")
    print("Preserved selection inside panel through two text-size changes",flush=True)
    hide()
    shot("17-regular-review")
    tap("android.widget.EditText")
    wait_keyboard(True)
    geometry("18-regular-retap")
    hide()
    print("First resize immediately after Back",flush=True)
    shell("settings put system font_scale 1.0")
    time.sleep(2)
    reopened = keyboard_shown()
    if reopened:
        shot("immediate")
        print("Keyboard reopened during immediate resize",flush=True)
        hide()
        time.sleep(2)
        print("Resizing after the IME has settled",flush=True)
        shell("settings put system font_scale 1.5")
        time.sleep(2)
        wait_keyboard(False)
        shell("settings put system font_scale 1.0")
        time.sleep(2)
    wait_keyboard(False)
    find("Vent clear now and keep a little room for the paxnel")
    shot("20-hidden-rescale")
    tap("android.widget.EditText")
    wait_keyboard(True)
    find("Vent clear now and keep a little room for the paxnel")
    geometry("22-regular-resume")
    body = "Vent clear now and keep a little room for the paxnel"
    for direction in (1, 0):
        shell("wm user-rotation lock",str(direction))
        time.sleep(2)
        geometry("23-turn-" + str(direction))
        print("IME after turn", direction, keyboard_shown(),flush=True)
    find(body)
    wait_keyboard(True)
    shell("input keyevent KEYCODE_MOVE_END")
    shell("input text", "s")
    find(body+"s")
    hide()
    time.sleep(1)
    for direction in (1,0):
        shell("wm user-rotation lock", str(direction))
        time.sleep(1)
        wait_keyboard(False)
        find(body+"s")
        shot("24-review-" + str(direction))
    close()
    logs=Path("fixture.log").read_text()
    assert "GET /v1/jobs" in logs and "POST /v1/sync" not in logs
    assert package not in adb("logcat","-b","crash","-d").decode(errors="replace")
    print("Recovered latest note and 54., discarded only the later edit. Zero sync calls.",flush=True)
    assert not missing, missing
    assert not reopened,"Keyboard reopened after Back and immediate text scaling"
missing = []
try:
    run()
except Exception:
    shot("failure")
    raise
finally:
    shell("wm user-rotation", original_rotation)
    shell("settings put system font_scale 1.0")
    shell("wm size reset")
    shell("wm density reset")
