"""Capture only the synthetic active visit header at adjoining phone widths."""
from pathlib import Path
actions=Path(__file__).with_name('android.py').read_text()
setup,marker,_=actions.partition('\nadb("reverse","tcp:8787","tcp:8787")')
assert marker
exec(compile(setup,"android.py","exec"))
assert os.environ.get("GITHUB_ACTIONS")=="true"
assert package=="com.ductdelta.mobile.nativepreview"
assert shell("getprop ro.build.version.sdk").strip()=="35"
assert shell("getprop ro.kernel.qemu").strip()=="1"
assert not any(Path("android-shots").iterdir())
adb("reverse","tcp:8787","tcp:8787")
shell("input keyevent KEYCODE_WAKEUP")
shell("wm dismiss-keyguard")
component=package+"/com.ductdelta.mobile.MainActivity"
try:
    shell("am start -W -n",component)
    find("Send code")
    type_field("alex@example.test")
    tap("Send code",True)
    find("Verify & sign in",True)
    tap("android.widget.EditText",True)
    shell("input text","123456")
    find("Your day")
    tap("Continue visit",True)
    find("Diagnosis")
    check_visit_unit()
    shell("wm density 320")
    shell("settings put system font_scale 2.0")
    for px in (800,720,640,560,528,508,496,480,460,420):
        shell(f"wm size {px}x1136")
        time.sleep(1.8)
        title=find("Diagnosis")
        shot(f"fit-{px}")
        print("Title",px,title.get("bounds"),flush=True)
except Exception:
    shot("failed-title")
    raise
finally:
    shell("wm size reset")
    shell("wm density reset")
    shell("settings put system font_scale 1.0")
