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
    editor()
    shell("input text","Vent")
    find("Vent")
    close()
    editor("Vent")
    with cannot_save():
        shell("input text","%sclear")
        find("Vent clear")
        time.sleep(1)
        shot("01-draft-keyboard")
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
        shell("input text","%slater")
        find("Vent clear later")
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
    logs=Path("fixture.log").read_text()
    assert "GET /v1/jobs" in logs and "POST /v1/sync" not in logs
    assert package not in adb("logcat","-b","crash","-d").decode(errors="replace")
    print("Recovered latest note and 54., discarded only the later edit. Zero sync calls.",flush=True)
try:
    run()
except Exception:
    shot("failure")
    raise
finally:
    shell("wm size reset")
    shell("wm density reset")
