"""Smallest portrait editor, same draft through process loss and a network outage."""
import os
import sys
from pathlib import Path

assert os.environ.get("GITHUB_ACTIONS") == "true"
source = Path(__file__).with_name("android.py").read_text()
exec(compile(source[:source.rindex('adb("reverse","tcp:8787"')], "android.py", "exec"))
assert "1" in {shell("getprop " + prop).strip() for prop in ("ro.kernel.qemu", "ro.boot.qemu")}
sdk = int(shell("getprop ro.build.version.sdk"))
assert sdk in (26, 30, 35, 36)
assert package == "com.ductdelta.mobile.nativepreview"
activity = package + "/com.ductdelta.mobile.MainActivity"
assert sys.argv[1] in ("ohm", "temperature", "pressure")
temperature = sys.argv[1] == "temperature"
pressure = sys.argv[1] == "pressure"
label = "°F" if temperature else "Ω"
text = "54" if temperature else "9000000.13000001"
expected = "Expected 55 ± 3 °F" if temperature else "Expected 9000000.01 ± 0.12 Ω"
if pressure:
    label, text, expected = "in. WC", "0.56", "Expected 0.5 ± 0.1 in. WC"
status = "Offline · Viewing saved work"
prefix = sys.argv[1] + "-"


def setup():
    adb("reverse", "tcp:8787", "tcp:8787")
    shell("input keyevent KEYCODE_WAKEUP")
    shell("wm dismiss-keyguard")
    shell("pm clear", package)
    shell("am start -W -n", activity)
    find("Send code")
    type_field("alex@example.test")
    tap("Send code", True)
    find("Verify & sign in")
    tap("android.widget.EditText")
    shell("input text", "123456")
    find("Your day")
    tap("Continue visit", True)
    tap("Enter reading", True)
    find("Save reading")
    targets = {n.get("text"): n for n in app_nodes(screen().iter("node")) if n.get("text") in "1234567890."}
    assert all(d in targets for d in text)
    for d in text:
        tap_node(targets[d])
        time.sleep(0.18)
    find(text)
    print("Entered", text, label, sdk, shell("settings get secure navigation_mode").strip())


def capture(name, offline, *, raw=text, unit=label, target=expected):
    find(status if offline else raw)
    nodes = find(target, snapshot=True)
    words = [w for n in app_nodes(nodes) for w in (n.get("text"), n.get("content-desc")) if w]
    print(name, words)
    shot(prefix + name)
    (out / (prefix + name + ".xml")).write_bytes(adb("exec-out", "cat", "/sdcard/field.xml"))
    assert (status in words) == offline and raw in words and raw + " " + unit in words
    if not (temperature or pressure):
        verdict = "Less than 0.001 Ω above range" if raw == text else "Within range"
        assert any(verdict.lower() in w.lower() for w in words)
    keys = check_meter_targets(nodes, status if offline else None, beside=unit if temperature or pressure else None)
    print(name, "Save", keys["Save reading"], "Key", keys["1"])
    left, y, right, bottom = keys["Save reading"]
    values = [list(map(int, re.findall(r"-?\d+", n.get("bounds")))) for n in app_nodes(nodes)]
    end = min(b for x, t, r, b in values if x == 0 and r == 640 and b >= bottom)
    print(name, "Bottom clearance", (end - bottom) / 2, "dp")
    assert bottom + 6 <= end, (keys["Save reading"], end)
    return keys


def check():
    setup()
    shell("wm density 320")
    shell("wm size 640x1136")
    shell("settings put system font_scale 2.0")
    time.sleep(3)
    assigned = capture("01-large", False)
    shell("am force-stop", package)
    adb("reverse", "--remove", "tcp:8787")
    shell("am start -W -n", activity)
    tap("Resume reading", True)
    assert capture("02-offline", True) == assigned
    if temperature:
        tap("°F")
        find("°C")
        shot(prefix + "03-menu")
        tap("°C")
        assert capture("04-celsius", True, unit="°C", target="Expected 12.778 ± 1.667 °C") == assigned
        tap("°C")
        tap("°F")
        find(expected)
        tap("Increase reading")
        find("55")
        tap("Decrease reading")
        find("54")
    elif pressure:
        tap(label)
        find("Pa")
        shot(prefix + "03-menu")
        tap("Pa")
        assert capture("04-pascal", True, unit="Pa", target="Expected 124.544 ± 24.909 Pa") == assigned
        tap("Pa")
        tap(label)
        find(expected)
    else:
        tap("Delete last digit")
        assert capture("04-deleted", True, raw=text[:-1]) == assigned
        tap("1")
        find(text)
    tap("Step help")
    tap("Return to keypad", True)
    assert capture("05-help-back", True) == assigned
    # Leave at most 496 dp for the editor, even if there is no navigation bar.
    top, bottom = assigned["1"][1], assigned["Save reading"][3]
    xml = ET.parse(out / (prefix + "02-offline.xml"))
    bounds = [list(map(int, re.findall(r"-?\d+", n.get("bounds")))) for n in app_nodes(xml.iter("node"))]
    a, b = next(((y, end) for x, y, right, end in bounds if x == 0 and right == 640 and 0 < y < top and end >= bottom), (0, 0))
    print("Content", a, b, "measured keys", top, bottom)
    if b - a > 992 and a > 0:
        shell("wm size", "640x" + str(1136 - (b - a - 992)))
        time.sleep(2)
        capture("06-short", True)
    assert package not in shell("logcat -b crash -d")
    print("All targets and values verified.")


try:
    check()
finally:
    shell("am force-stop", package)
    shell("settings put system font_scale 1.0")
    shell("wm size reset")
    shell("wm density reset")
