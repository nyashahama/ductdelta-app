"""Check the actual last-reading button on the combined preview, with a fractional value."""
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

def start():
    shell("am force-stop",package)
    shell("am start -W -n",component)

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
    value = "54.125"
    for d in value:tap(d)
    find(value)
    tap("Save reading",True)
    find("Is the fan running?",True)
    for index,(width,scale) in enumerate([(360,1),(320,1.5),(412,2),(390,2),(360,2),(336,2),(320,2),(296,2),(284,2),(272,2),(248,2)]):
        shell('wm size',f'{2*width}x2200')
        shell('settings put system font_scale',str(scale))
        time.sleep(2)
        button=find("Correct last result",True,action=True,snapshot=True)
        name=f'{index:02d}-last-{width}'
        shot(name)
        seen = [(n.get('text'),n.get('content-desc'),n.get('bounds')) for n in button
                if any(x in (n.get(key) or '') for key in ('text','content-desc')
                    for x in ('Last reading','54.125','Correct last result'))]
        print('Last result',name,seen,flush=True)
        caption = "Last reading · 54.125 °F" if index == 0 else "Last reading\n54.125 °F"
        readings = [bounds for text, desc, bounds in seen if text == caption]
        assert len(readings) == 1, (caption, seen)
        left, top, right, bottom = map(int,re.findall(r"-?\d+",readings[0]))
        assert 0 <= left < right <= 2*width and 0 <= top < bottom <= 2200
        if width == 360 and scale == 2:
            assert 150 <= bottom-top <= 160, (left, top, right, bottom)
        if width == 248:
            assert 225 <= bottom-top <= 240, (left, top, right, bottom)
    tap('Correct last result',True)
    find('SAVED RESULT', True)
    find('54.125 °F', True)
    shot('11-edit')
try:
    run()
finally:
    shell("settings put system font_scale 1.0")
    shell("wm size reset")
    shell("wm density reset")
