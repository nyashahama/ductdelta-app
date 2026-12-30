"""Capture system bars on a fresh stock emulator before, during and after text entry."""
from pathlib import Path
setup, marker, _ = Path(__file__).with_name('android.py').read_text().partition('\nadb("reverse","tcp:8787","tcp:8787")')
assert marker
exec(compile(setup, 'android.py', 'exec'))
assert os.getenv('GITHUB_ACTIONS')=='true' and package=='com.ductdelta.mobile.nativepreview'
assert adb("get-serialno").decode().strip().startswith("emulator-")
sdk=shell("getprop ro.build.version.sdk").strip()
assert sdk in ('35','36')
assert 'Override' not in shell("wm size") and 'Override' not in shell('wm density')
shell("input keyevent KEYCODE_WAKEUP")
shell("wm dismiss-keyguard")
shell("settings put secure show_ime_with_hard_keyboard 1")
original=shell("cmd uimode night").strip().split()[-1]
font=shell("settings get system font_scale").strip()
assert original in ("yes","no","auto")
print("Settings",sdk,original,font,shell('settings get secure default_input_method').strip(),flush=True)
contrast=os.environ['DD_NAV_TRIAL']=='contrast'
print("Animations",[shell("settings get global",k).strip() for k in ("animator_duration_scale","window_animation_scale","transition_animation_scale")],contrast,flush=True)
def capture(name,keyboard):
    wait_keyboard(keyboard)
    shot(name)
    state=shell("dumpsys window displays").splitlines()
    lines=[line.strip()[:160] for line in state if re.search('mCurrentFocus=|mImeInputTarget=|mLastAppearance=|mAppearance=|mNavBarColorManagedByIme|appearance=|mNavigationColorWindow=',line)]
    debug=shell("dumpsys activity service com.android.systemui/.SystemUIService LightBarController")
    nav=[s.strip()[:156] for s in debug.splitlines() if any(x in s for x in ("mNavigationBar","mNavBar","mAppearance=","mQsExpanded","mHasLightNavigation"))]
    print("Bars",name,lines[:10],nav[:10],flush=True)
    assert keyboard_shown()==keyboard

def check(code,night,small):
    shell("am force-stop",package)
    shell("cmd uimode night",night)
    shell("wm size", "720x1280" if small else "reset")
    shell("wm density", "320" if small else "reset")
    time.sleep(2)
    def launch(command,*items):
        if command=="am start -W -n" and contrast:
            items+=("--ez","trySystemContrast","true")
        return shell(command,*items)
    start_after_theme_change(launch)
    find("Send code")
    find("Welcome back")
    capture(code+"-login",False)
    time.sleep(3)
    capture(code+"-rest",False)
    for cycle in ('first','again'):
        tap("android.widget.EditText",True)
        wait_keyboard(True)
        find("android.widget.EditText")
        capture(code+"-"+cycle,True)
        if cycle=='first':
            time.sleep(4)
            capture(code+"-open",True)
        if small and cycle=='again':
            shell('settings put system font_scale 1.5')
            time.sleep(2)
            capture(code+"-larger",True)
        shell("input keyevent KEYCODE_BACK")
        wait_keyboard(False)
        find("Send code")
        capture(code+"-"+cycle+"-closed",False)
    if small:
        shell('settings put system font_scale 1.0')
        time.sleep(1)
try:
    for code,theme,small in [('10','no',False),('20','yes',False),('30','yes',True),('40','no',True),('50','no',False)]:
        check(code,theme,small)
finally:
    shell("am force-stop",package)
    shell("cmd uimode night",original)
    shell('settings delete system font_scale' if font=='null' else 'settings put system font_scale '+font)
    shell("wm size reset")
    shell("wm density reset")
