"""Exercise a fresh Android install through TalkBack-visible UI, keeping synthetic screenshots."""
import json
import os
import pathlib
import re
import subprocess
import time
from urllib.request import urlopen
import xml.etree.ElementTree as ET

from android_controls import (
    app_nodes, append_report_cause, prepend_work_email,
    day_rail, decline_microphone, issue_choices, keyboard_target, launch_timings,
    library_swipe, move_to_end, package, restored_manual_row, saved_heading, saved_sync_button,
    start_after_theme_change, touch_targets, wait_for_clipboard,
)
from android_controls import reveal_copy_action

out = pathlib.Path("android-shots")
out.mkdir(exist_ok=True)


def adb(*args):
    return subprocess.check_output(["adb", *map(str, args)],timeout=60)


def shell(*args):
    return adb("shell", *args).decode()


def screen():
    # On older Android versions a dump can exit successfully without writing
    # when the UI is busy. Never act on a node from a previous screen.
    shell("rm","-f","/sdcard/field.xml")
    shell("uiautomator","dump","/sdcard/field.xml")
    return ET.fromstring(adb("exec-out","cat","/sdcard/field.xml"))


def find(text, scroll=False, action=False, *, contains=False, snapshot=False, attempts=None):
    nodes = []
    for attempt in range(attempts or (18 if scroll else 12)):
        try:
            nodes = list(screen().iter("node"))
        except (ET.ParseError,subprocess.CalledProcessError):
            time.sleep(1)
            continue
        # On cold KVM boots the emulator launcher can show a system ANR
        # over a healthy app. Never dismiss a DuctDelta error.
        if any(n.get("text") == "System UI isn't responding" for n in nodes):
            wait = next((n for n in nodes if n.get("text") == "Wait"), None)
            if wait is not None:
                tap_node(wait)
                time.sleep(1)
                continue
        if any(n.get("text") == "Quickstep isn't responding" for n in nodes):
            dismiss = next((n for n in nodes if n.get("text") == "Close app"), None)
            if dismiss is not None:
                tap_node(dismiss)
                time.sleep(1)
                continue
        # A cold boot can still be showing the launcher's search box
        # when am start returns. Never type or swipe until the app appears.
        controls = app_nodes(nodes)
        if not controls:
            time.sleep(0.5)
            continue
        parents = {child: parent for parent in controls for child in parent}
        for node in controls:
            if contains:
                if text not in node.get("text",""):
                    continue
            elif text not in (node.get("content-desc"),node.get("text"),node.get("class"),node.get("resource-id")):
                continue
            if action:
                # Compose can publish a fully clipped child at a scroll edge.
                bounds = list(map(int,re.findall(r"-?\d+", node.get("bounds",""))))
                if len(bounds) != 4 or bounds[2] <= bounds[0] or bounds[3] <= bounds[1]:
                    continue
                # The title and primary action may share a label. A Compose
                # text child inherits the click target of its containing button.
                target = node
                while target is not None and target.get("clickable") != "true":
                    target = parents.get(target)
                if target is None or target.get("enabled") != "true":
                    continue
            return controls if snapshot else node
        # The repair editor extends past several screens of readings and parts.
        if scroll and attempt in (1,3,5,7,9,11,13):
            # Use the active display bounds, including a compact override.
            sizes = re.findall(r"(\d+)x(\d+)",shell("wm size"))
            width, height = map(int,sizes[-1])
            shell("input swipe",width//2,height*3//4,width//2,height//3,380)
        time.sleep(0.5)
    shot("failed")
    print("Visible packages", sorted({n.get("package", "") for n in nodes}))
    print("Preview labels", [n.get("text") for n in app_nodes(nodes) if n.get("text") and not n.get("text").isdigit()])
    raise AssertionError(f"Missing {text}")


def cold_day(connection):
    """Take a single sample on a force-stopped, signed-in preview."""
    shell("am force-stop", package)
    start = shell("am start -W -n", package + "/com.ductdelta.mobile.MainActivity")
    find("Your day")
    find("Civic Center", action=True)
    pid = shell("pidof", package).strip()
    assert pid.isdigit(), pid
    raw = shell("logcat", "-d", "-b", "main", "-v", "raw", "--pid=" + pid, "-s", "DuctDeltaStart:I")
    first, ready = launch_timings(start, raw)
    line = f"{connection} first_frame_ms={first} process_to_ready_ms={ready}"
    print(line, flush=True)
    (out / (connection + "-startup.txt")).write_text(line + "\n")


def check_control(step, **expected):
    with urlopen("http://127.0.0.1:8787/__field/" + step, timeout=40) as response:
        actual = json.load(response)
    assert actual == expected, actual


def check_lead_reply():
    # Stopping an unsafe check did not send a request. Ask explicitly.
    tap("Ask a lead", True)
    tap("Jo Field · Lead", True)
    type_field("Review%spanel%saccess")
    tap("Send question", True)
    find("Waiting for acknowledgement.")
    find("Cancel request", True, action=True)
    check_control("hold-job", ready=False, requested=False)
    check_control("await-reply", checking=True)
    sent = "SENT · 1 JUL 2026 · 07:20 CDT"
    replied = "REPLY FROM JO FIELD · 07:22 CDT"
    waiting = find("Review panel access", snapshot=True)
    assert sent in {n.get("text") for n in waiting}
    shot("103-waiting-lead")
    tap("Cancel request")
    find("Cancel request?")
    tap("Go back")
    find("Waiting for acknowledgement.")
    check_control("acknowledge", acknowledged=True)
    find("Waiting for a reply.")
    find("Acknowledged · 07:21 CDT")
    shot("104-acknowledged")
    check_control("answer", answered=True)
    answer = "Call me to review the panel."
    # Wait across a real 20-second interval, without pulling to refresh.
    replies = find(answer, snapshot=True, attempts=68)
    assert {sent, replied} <= {n.get("text") for n in replies}
    assert not any(n.get("text") == "Cancel request" for n in replies)
    shot("105-lead-reply")
    shell("am force-stop", package)
    check_control("disconnect", connected=False)
    shell("am start -W -n", package + "/com.ductdelta.mobile.MainActivity")
    tap("Review safety stop")
    tap("Ask a lead", True)
    find("Saved replies")
    saved = find(answer, snapshot=True)
    assert {sent, replied} <= {n.get("text") for n in saved}
    assert not any(n.get("text") in {"Cancel request", "Jo Field · Lead", "Send question"} for n in saved)
    shot("106-saved-reply")
    check_control("reconnect", connected=True)


def check_safety_stop():
    """The warning must survive a cold start before and after the server records it."""
    def start():
        shell("am start -W -n", package + "/com.ductdelta.mobile.MainActivity")
        find("Your day")

    def review(message, capture):
        tap("Review safety stop")
        find("Safety stop. Do not perform this check. Consult your lead.", True)
        labels = {n.get("text") for n in find(message, True, snapshot=True)}
        assert not {"Is the fan running?", "Skip or report a concern", "Submit answer"} & labels, labels
        shot(capture)

    shell("am force-stop", package)
    shell("wm size reset")
    shell("wm density reset")
    shell("settings put system font_scale 1.0")
    time.sleep(2)
    start()
    tap("Civic Center", True)
    tap("Continue diagnosis", True)
    find("Is the fan running?", True)
    tap("Skip or report a concern", True)
    tap("Not safe to do", True)
    find("Stop and skip unsafe check", True, action=True)
    check_control("disconnect", connected=False)
    tap("Stop and skip unsafe check")
    find("Offline · 1 waiting")
    shell("am force-stop", package)
    check_control("safety-result", recorded=False)
    start()
    find("Offline · 1 waiting")
    find("Review safety stop", action=True)
    shot("100-offline-stop")
    review("Safety report awaiting confirmation.", "101-unconfirmed-stop")
    shell("am force-stop", package)
    check_control("reconnect", connected=True)
    start()
    review("Safety report recorded on this visit.", "102-recorded-stop")
    check_control("safety-result", recorded=True)


def cold_saved_day():
    # The server must still be waiting for Day when the job opens.
    control = "http://127.0.0.1:8787/__field/"
    with urlopen(control + "hold-day", timeout=5) as response:
        assert not json.load(response)["ready"]
    try:
        cold_day("online")
        find("CHECKING SAVED JOBS")
        shot("86-checking-jobs")
        with urlopen(control + "hold-job", timeout=5) as response:
            assert not json.load(response)["ready"]
        tap("Civic Center")
        preview = find("No cooling in the west lobby", snapshot=True)
        labels = {n.get("text") for n in preview}
        assert {"Checking for updates…", "Civic Center"} <= labels, labels
        assert "Continue diagnosis" not in labels, labels
        shot("89-saved-preview")
    finally:
        with urlopen(control + "resume-day", timeout=5) as response:
            receipt = json.load(response)
        with urlopen(control + "resume-job", timeout=5) as response:
            details = json.load(response)
    assert receipt == {"ready": True, "opened": True}, receipt
    assert details == {"ready": True, "requested": True}, details
    current = find("Continue diagnosis", True, snapshot=True)
    assert all(n.get("text") != "Checking for updates…" for n in current)
    find("Work order")
    tap("Back")
    find("Your day")


def tap(text, scroll=False):
    tap_node(find(text,scroll,action=True))


def tap_node(node):
    left, top, right, bottom = map(int,re.findall(r"-?\d+",node.get("bounds")))
    assert right>left and bottom>top
    shell("input tap", (left+right)//2, (top+bottom)//2)


def shot(name):
    time.sleep(0.6)
    data=adb("exec-out","screencap","-p")
    assert data.startswith(b"\x89PNG") and len(data)>5000
    (out/(name+".png")).write_bytes(data)
    # Lab only. Exercise the same target Android exposes at the top or bottom of
    # the list, without swiping by hand or activating the underlying action.
    if name in {"failed", "82-starting", "89-saved-preview", "103-waiting-lead"}:
        return
    before = capture_window(name)
    if name.split("-")[0] not in {
        "04", "06", "14", "22", "33", "48", "52", "53", "54", "56",
        "68", "71", "72", "90", "91", "92", "94", "99", "100", "107", "126",
    } or before is None:
        return
    targets = clipped_controls(before)
    result = {"targets": targets}
    if targets:
        target = targets[0]
        response = shell("am", "instrument", "-w", "-r", "-e", "target",
                         ",".join(map(str, target)), "com.ductdelta.inspect/.Scroll")
        record = dict(re.findall(r"^INSTRUMENTATION_RESULT: (\w+)=(.*?)\r?$", response, re.M))
        if "state" not in record:
            raise AssertionError(response[-180:])
        result.update(record)
        capture_window(name + "-focused", True)
    print(name, result, flush=True)
    (out / (name + ".json")).write_text(json.dumps(result))


def clipped_controls(page):
    density = int(page.get("density")) / 160
    def box(element):
        return list(map(int, re.findall(r"-?\d+", element.get("bounds"))))
    parents = {n: p for p in page.iter("node") for n in p}
    result = []
    for node in page.iter("node"):
        if node.get("enabled") != "true" or node.get("clickable") != "true":
            continue
        bounds = box(node)
        left, top, right, bottom = bounds
        ancestor = parents.get(node)
        clipped = False
        while ancestor is not None:
            if ancestor.get("scrollable") == "true":
                _, start, _, end = box(ancestor)
                top, bottom = max(top, start), min(bottom, end)
                if top <= start+1 or bottom >= end-1:
                    clipped = True
            ancestor = parents.get(ancestor)
        if clipped and 0 < bottom-top < 48*density-0.51:
            result.append(bounds)
    return result


def capture_window(name, snapshot=False):
    if snapshot:
        time.sleep(0.6)
        data = adb("exec-out", "screencap", "-p")
        assert data.startswith(b"\x89PNG") and len(data) > 5000
        (out / (name + ".png")).write_bytes(data)
    stamp = time.monotonic()
    try:
        nodes = screen()
        # Drop system controls, e.g. accounts offered by a keyboard.
        if not any(node.get("package") == package for node in nodes.iter("node")):
            print("No field controls", name, flush=True)
            return
        for parent in list(nodes.iter()):
            for node in list(parent):
                if node.get("package") != package:
                    parent.remove(node)
        nodes.set("density", shell("wm density").strip().split()[-1])
        nodes.set("font", shell("settings get system font_scale").strip())
        nodes.set("elapsed", str(round(time.monotonic() - stamp, 3)))
        ET.ElementTree(nodes).write(out / (name + ".xml"), encoding="utf-8")
        return nodes
    except (ET.ParseError, subprocess.CalledProcessError) as error:
        print("No hierarchy", name, type(error).__name__, flush=True)


def type_field(value, *, append=False):
    field = "android.widget.EditText"
    editor = find(field,action=True)
    tap_node(editor)
    if append:
        move_to_end(lambda: find(field,action=True), shell, editor.get("text"))
    shell("input text",value)
    time.sleep(0.6)
    if keyboard_shown():
        shell("input keyevent KEYCODE_BACK")
        wait_keyboard(False)


def keyboard_shown():
    # InputMethodService reports the visible decor on recent Android and
    # the input view + window on API 26. Focus alone survives Back.
    state = shell("dumpsys input_method")
    if "mDecorViewVisible=" in state:
        return "mDecorViewVisible=true" in state
    if "mIsInputViewShown=" in state and "mWindowVisible=" in state:
        return "mWindowVisible=true" in state and "mIsInputViewShown=true" in state
    return "mInputShown=true" in state if "mInputShown=" in state else None


def wait_keyboard(visible):
    for _ in range(30):
        shown = keyboard_shown()
        if shown == visible:
            return
        time.sleep(0.2)
    shot("failed-keyboard")
    raise AssertionError(f"Expected keyboard visible={visible}")


def reopen_field(partial, *, replacement=None):
    # A connected hardware keyboard can otherwise suppress the software IME.
    previous = shell("settings get secure show_ime_with_hard_keyboard").strip()
    try:
        shell("settings put secure show_ime_with_hard_keyboard 1")
        tap("android.widget.EditText")
        wait_keyboard(True)
        shell("input text",partial)
        shell("input keyevent KEYCODE_BACK")
        wait_keyboard(False)
        tap("android.widget.EditText")
        wait_keyboard(True)
        field = find("android.widget.EditText",action=True)
        expected = (partial, "•"*len(partial)) if partial.isdigit() else (partial,)
        assert field.get("focused") == "true" and field.get("text") in expected
        shell("input keyevent KEYCODE_BACK")
        wait_keyboard(False)
        if replacement:
            button = find("Clear search",action=True)
            assert button.get("content-desc") == "Clear search"  # Inline icon, not the results footer.
            tap_node(button)
            wait_keyboard(True)
            field = find("android.widget.EditText",action=True)
            assert field.get("focused") == "true" and field.get("text") in ("","Fault code, part or keyword")
            # Submit with the keyboard open, just as a technician does.
            shell("input text",replacement)
            tap("Search")
            wait_keyboard(False)
            find("SEARCH RESULTS")
            assert not any(n.get("class") == "android.widget.EditText" and n.get("focused") == "true"
                           for n in screen().iter("node")), "Submitting search refocused the input"
    finally:
        if previous == "null":
            shell("settings delete secure show_ime_with_hard_keyboard")
        else:
            shell("settings put secure show_ime_with_hard_keyboard",previous)


def dark_system_sign_in():
    # Use a separate cold launch. Restore the device theme before the IME tour.
    previous = shell("cmd uimode night").strip().split()[-1]
    if previous not in ("yes","no","auto"):
        raise RuntimeError("Use a disposable emulator with standard night mode settings")
    try:
        shell("cmd uimode night yes")
        time.sleep(2)
        assert shell("cmd uimode night").strip().endswith("yes")
        shell("pm clear",package)
        start_after_theme_change(shell)
        find("Send code")
        find("Welcome back")
        shot("83-dark-system")
    finally:
        shell("am force-stop",package)
        shell("cmd uimode night",previous)
        time.sleep(2)


def compact_sign_in():
    previous = shell("settings get secure show_ime_with_hard_keyboard").strip()
    scale = shell("settings get system font_scale").strip()
    address = "alex@example.test"
    adb("reverse","--remove","tcp:8787")
    try:
        shell("settings put secure show_ime_with_hard_keyboard 1")
        shell("wm size 640x1136")
        shell("wm density 320")
        shell("settings put system font_scale 2.0")
        time.sleep(2)
        shell("pm clear",package)
        shell("am start -W -n",package+"/com.ductdelta.mobile.MainActivity")
        tap("android.widget.EditText",True)
        wait_keyboard(True)
        assert find("android.widget.EditText").get("focused") == "true"
        shell("input text",address)
        tap("Send code")
        wait_keyboard(False)
        find("No connection. Check your network and try again.")
        tap("android.widget.EditText")
        wait_keyboard(True)
        # Do not scroll between checks. All three elements must be on screen.
        for key, name in (("HOME","41-compact-email"),("END","42-compact-email-end")):
            shell("input keyevent KEYCODE_MOVE_"+key)
            assert find("android.widget.EditText",action=True).get("text") == address
            find("No connection.")
            find("Send code",action=True)
            shot(name)
        # Moving through a longer address should preserve all of the text.
        prefix = "regional.service."
        try:
            prepend_work_email(lambda: find("android.widget.EditText", action=True), shell, address, prefix)
            for key, name in (("HOME","43-long-email"),("END","44-long-email-end")):
                shell("input keyevent KEYCODE_MOVE_"+key)
                editor = find("android.widget.EditText", action=True)
                assert editor.get("focused") == "true", f"Work email lost focus after {key}"
                assert editor.get("text") == prefix + address, f"Work email changed after {key}"
                shot(name)
        except AssertionError:
            shot("failed-email")
            raise
    finally:
        shell("am force-stop",package)
        shell("wm size reset")
        shell("wm density reset")
        if previous == "null":
            shell("settings delete secure show_ime_with_hard_keyboard")
        else:
            shell("settings put secure show_ime_with_hard_keyboard",previous)
        if scale == "null":
            shell("settings delete system font_scale")
        else:
            shell("settings put system font_scale",scale)
        adb("reverse","tcp:8787","tcp:8787")
        time.sleep(2)


def check_landscape_day(banner):
    if shell("getprop ro.build.version.sdk").strip() != "35":
        return
    scale = shell("settings get system font_scale").strip()
    rotation = shell("wm user-rotation").strip()
    assert re.fullmatch(r"free|lock [0-3]", rotation), rotation

    def check_actions(height):
        find(banner, action=True)
        for _ in range(6):
            nodes = find("Continue visit", action=True, snapshot=True)
            if day_rail(nodes, 320, height=height):
                return
            time.sleep(0.5)
        shot("failed")
        for node in app_nodes(nodes):
            flags = ("selected", "enabled", "clickable", "scrollable")
            if any(node.get(key) == "true" for key in ("selected", "clickable", "scrollable")):
                print("Day layout", node.get("bounds"),
                      {key: node.get(key) for key in flags},
                      [n.get("text") for n in node.iter("node") if n.get("text")])
        raise AssertionError("Expected a side rail, room to read Day and a pinned visit")

    try:
        shell("wm size 640x1136")
        shell("wm density 320")
        shell("settings put system font_scale 2.0")
        shell("wm user-rotation lock 1")
        time.sleep(2)
        check_actions(640)
        shot("93-landscape-day")
        if shell("settings get secure navigation_mode").strip() == "0":
            # Three buttons sit at the side. Take 24 dp off the height to
            # exercise the same vertical budget as the bottom gesture bar.
            shell("wm size 592x1136")
            check_actions(592)
    finally:
        shell("wm user-rotation", rotation)
        shell("wm size reset")
        shell("wm density reset")
        if scale == "null":
            shell("settings delete system font_scale")
        else:
            shell("settings put system font_scale", scale)
        time.sleep(2)


def check_saved_pages():
    compact = shell("getprop ro.build.version.sdk").strip() == "35"
    scale = shell("settings get system font_scale").strip()
    try:
        if compact:
            shell("wm size 640x1136")
            shell("wm density 320")
            shell("settings put system font_scale 2.0")
            time.sleep(2)
        for title, number, image in [("Specifications", 3, "90-specifications"),
                                     ("Fault codes", 4, "91-fault-codes")]:
            for _ in range(18):
                try:
                    nodes = app_nodes(screen().iter("node"))
                except (ET.ParseError, subprocess.CalledProcessError):
                    continue
                header = saved_heading(nodes, title, number, compact)
                swipe = library_swipe(nodes)
                if header is not None:
                    if compact:
                        # The pinned shortcut used to leave only about 148 dp.
                        assert swipe and swipe[3] >= 2 * 228, f"Short list at 200% type: {swipe}"
                    break
                if swipe is None:
                    continue
                x, y, end, _ = swipe
                if any(n.get("text") == f"PAGE {number} · TEXT SAVED" for n in nodes):
                    y, end = end, y
                shell("input swipe", x, y, x, end, 460)
            else:
                shot("failed")
                raise AssertionError(f"Missing {title} or page {number}")
            # Open the last page with one tap while the scheduled account
            # request is blocked. The saved manual must remain usable.
            if number == 4:
                with urlopen("http://127.0.0.1:8787/__field/hold-offline-poll", timeout=60) as response:
                    assert json.load(response)["held"]
            tap_node(header)
            find("Manual page")
            if number == 4:
                with urlopen("http://127.0.0.1:8787/__field/resume-offline-poll", timeout=5) as response:
                    assert json.load(response)["held"]
            if number == 3:
                find("Follow the manufacturer’s safety procedures.", True)
                tap("Next page", True)
            find("Check the unit model before using this table.", True)
            shell("input keyevent KEYCODE_BACK")
            # Allow the list to settle, without swiping. Even after Next page,
            # Back should reveal the original heading and its whole page label.
            for _ in range(5):
                restored = find(title, action=True, snapshot=True)
                if restored_manual_row(restored, title, number, compact):
                    break
            else:
                shot("failed")
                raise AssertionError(f"Clipped {title} or saved status for page {number} after Back")
            shot(image)
    finally:
        if compact:
            shell("wm size reset")
            shell("wm density reset")
            if scale == "null":
                shell("settings delete system font_scale")
            else:
                shell("settings put system font_scale", scale)
            time.sleep(2)


def check_meter_targets(nodes, status=None, *, beside=None):
    # The display profiles below use 320 dpi, two pixels per dp. A partially
    # clipped Save button can still expose its complete label and accept taps.
    required = {key: 64 for key in "123456789±0."}
    required["Save reading"] = 60
    if beside:
        tools = (beside, "Increase reading", "Decrease reading", "Step help", "Delete last digit")
        required.update(dict.fromkeys(tools, 48))
    if status:
        required[status] = 48
    bounds = {}
    for node in app_nodes(nodes):
        if node.get("clickable") != "true":
            continue
        for child in node.iter("node"):
            label = child.get("text") or child.get("content-desc")
            if label in required:
                assert node.get("enabled") == "true", label
                left, top, right, bottom = map(int, re.findall(r"-?\d+", node.get("bounds")))
                visible = min(right - left, bottom - top)
                assert visible >= 2 * required[label], f"{label}: only {visible / 2} dp visible"
                if beside and label == "Save reading":
                    # A tall label can leave a 60 dp target even after part
                    # of the 12 dp button padding has been cut off.
                    _, start, _, end = map(int, re.findall(r"-?\d+", child.get("bounds")))
                    assert min(start - top, bottom - end) >= 24, (label, start - top, bottom - end)
                if label != status:
                    bounds[label] = left, top, right, bottom
                del required[label]
    assert not required, f"Missing meter controls: {list(required)}"
    if beside:
        bottom = bounds["3"][1]
        for tool in tools:
            left, top, _, end = bounds[tool]
            assert left >= bounds["3"][2] and top >= bottom and end <= bounds["."][3], tool
            bottom = end
        del bounds[beside]  # The selected unit can change width.
    return bounds


def enlarged_meter(status):
    # At 360 × 640 dp even the enlarged Save label must clear the navigation bar.
    def capture(expected, name):
        nodes = find(expected, snapshot=True)
        assert any(n.get("text") == "54" for n in nodes)
        shot(name)
        return check_meter_targets(nodes, status)

    scale = shell("settings get system font_scale").strip()
    try:
        shell("settings put system font_scale 2.0")
        time.sleep(2)
        fahrenheit = "Expected 55 ± 3 °F"
        keys = capture(fahrenheit, "121-enlarged-offline" if status else "120-enlarged-meter")
        if status:
            tap("°C")
            converted = capture("Expected 12.778 ± 1.667 °C", "122-enlarged-celsius")
            assert converted == keys, f"Switching units moved the enlarged keypad: {keys} to {converted}"
            tap("°F")
            find(fahrenheit)
        # Check the smaller phone before scrolling. The same Save label used
        # to pass even when the bottom of its target was under the system bar.
        shell("wm size 640x1136")
        time.sleep(2)
        small = check_meter_targets(find(fahrenheit, snapshot=True), status, beside="°F")
        if status:
            tap("°F")
            tap("°C")
            nodes = find("Expected 12.778 ± 1.667 °C", snapshot=True)
            assert check_meter_targets(nodes, status, beside="°C") == small
            tap("°C")
            tap("°F")
            find(fahrenheit)
        # With a 24 dp status bar, remove another 6 dp to match the
        # 490 dp left by a taller bar and three-button navigation.
        # Exercise both sides of the transition to larger range labels,
        # a wrapping prompt and a full-size toolbar with an offline label.
        transitions = []
        for dimensions, setting in (
            ("640x1124", "1.0"),
            ("640x1124", "1.15"),
            ("640x1124", "1.2"),
            ("720x1344", "1.15"),
            ("720x1560", "2.0"),
        ):
            shell("wm size", dimensions)
            shell("settings put system font_scale", setting)
            time.sleep(2)
            nodes = find(fahrenheit, snapshot=True)
            assert any(n.get("text") == "54" for n in nodes)
            transitions.append(check_meter_targets(nodes, status))
        return keys, small, transitions
    finally:
        if scale == "null":
            shell("settings delete system font_scale")
        else:
            shell("settings put system font_scale", scale)


def check_local_reading(connection, capture):
    nodes = find(connection, snapshot=True)
    labels = {node.get("text") for node in nodes}
    assert {"No changes waiting", "Saved drafts", "1 draft · Only on this phone"} <= labels
    assert not {"All changes sent", "Sync now"} & labels
    shot(capture)


def compact_meter(offline=None):
    # 320 × 568, 568 × 320 and 360 × 640 dp including the bars. Check the visible
    # accessibility tree before any swipe can hide the readout.
    def capture(name):
        find("54")
        nodes = find("Save reading", action=True, snapshot=True)
        shot(name)
        assert any(n.get("text") == "54" for n in nodes)
        assert any(n.get("content-desc") == "Back" for n in nodes)
        return check_meter_targets(nodes, offline)

    try:
        shell("wm size 640x1136")
        shell("wm density 320")
        time.sleep(2)
        small = capture("113-offline-meter" if offline else "40-compact-meter")
        tap("°C")
        find("Expected 12.778 ± 1.667 °C")
        converted = capture("114-offline-celsius" if offline else "41-compact-celsius")
        assert converted == small, "Changing units moved the keypad"
        tap("°F")
        find("Expected 55 ± 3 °F")
        assert check_meter_targets(find("54", snapshot=True), offline) == small

        rotation = shell("wm user-rotation").strip()
        assert re.fullmatch(r"free|lock [0-3]", rotation), rotation
        try:
            shell("wm user-rotation lock 1")
            time.sleep(2)
            wide = capture("119-landscape-offline" if offline else "118-landscape-meter")
            assert wide["Save reading"][2] < wide["1"][0], "Expected the keypad beside the reading"
            tap(".")
            find("54.")
            tap("Delete last digit")
            find("54")
            short = None
            if shell("settings get secure navigation_mode").strip() in ("0", "null"):
                # Three buttons sit at the side. Remove 24 dp of height
                # to give both columns the space left by a gesture bar.
                shell("wm size 592x1136")
                time.sleep(2)
                short = check_meter_targets(find("54", snapshot=True), offline)
                assert short["Save reading"][2] < short["1"][0]
                assert max(bottom for _, _, _, bottom in short.values()) <= 592
        finally:
            shell("wm user-rotation", rotation)

        # This intermediate size used to restore the toolbar too soon.
        shell("wm size 720x1280")
        time.sleep(2)
        medium = capture("115-offline-360" if offline else "112-meter-360")
        # After rotation the editor may still use the larger window's
        # spacing. Check all the targets before any tap or scroll can help.
        for dimensions, expected in (("640x1136", small), ("720x1280", medium)):
            shell("wm size", dimensions)
            time.sleep(2)
            resized = check_meter_targets(find("54", snapshot=True), offline)
            assert resized == expected, f"Meter did not refit after resizing to {dimensions}"
        enlarged = enlarged_meter(offline)
    finally:
        shell("wm size reset")
        shell("wm density reset")
        time.sleep(2)
    find("54")
    return small, wide, short, medium, enlarged


def compact_note_bounds(shot_name, landscape):
    # Hit testing alone can accept the edge of a clipped button. On these
    # 320 dpi phones the complete 48 dp target needs at least 96 pixels.
    close = form_action("Close note", "Vent")
    # A gesture keyboard can leave room only for the editor and two buttons.
    # Check after typing so an empty field's placeholder cannot pass this test.
    nodes = app_nodes(find("Vent", snapshot=True))
    labels = {n.get(key) for n in nodes for key in ("text", "content-desc")}
    if "Save for team" in labels:
        assert landscape, labels
        save = form_action("Save for team", "Vent")
    else:
        assert "Team note" in labels, labels
        save = form_action("Save note", "Vent")
    field = find("Vent")
    frame = re.search(
        r"type=ime frame=\[\d+,(\d+)\]\[(\d+),(\d+)\][^\n]* visible=true",
        shell("dumpsys window displays"),
    )
    assert frame, "Missing the visible keyboard frame"
    top, width, height = map(int, frame.groups())
    assert (width > height) == landscape, frame[0]
    shot(shot_name)
    for control in (field, close, save):
        x, y, right, bottom = map(int, re.findall(r"-?\d+", control.get("bounds")))
        assert 0 <= x < right <= width and 0 <= y < bottom <= top, (control.attrib, frame[0])
        assert min(right - x, bottom - y) >= 96, control.attrib


def start_visit_note():
    compact = shell("getprop ro.build.version.sdk").strip() == "35"
    scale = shell("settings get system font_scale").strip()
    try:
        if compact:
            shell("wm size 640x1136")
            shell("wm density 320")
            shell("settings put system font_scale 2.0")
            time.sleep(2)
        tap("Note")
        find("Close note")
        wait_keyboard(True)
        shell("input text","Vent")
        if compact:
            compact_note_bounds("127-note-keyboard", landscape=False)
        else:
            form_action("Save note", "Vent")
        editor = find("Close note", snapshot=True)
        # The covered visit must be absent from the accessibility tree.
        labels = {n.get(key) for n in editor for key in ("text", "content-desc")}
        assert "Team note" in labels, labels
        assert not {"Diagnosis", "More actions"} & labels, labels
        # A focused editor must leave the visit without a keyboard.
        tap("Close note")
        wait_keyboard(False)
        find("Diagnosis")
        assert keyboard_shown() is False, "Keyboard returned after Close note"
        if compact:
            rotation = shell("wm user-rotation").strip()
            try:
                shell("wm user-rotation lock 1")
                time.sleep(2)
                tap("Note")
                wait_keyboard(True)
                compact_note_bounds("128-note-landscape", landscape=True)
                tap("Close note")
                wait_keyboard(False)
            finally:
                shell("wm user-rotation", rotation)
    finally:
        if compact:
            shell("wm size reset")
            shell("wm density reset")
            if scale == "null":
                shell("settings delete system font_scale")
            else:
                shell("settings put system font_scale", scale)
            time.sleep(2)


def lost_note_receipt():
    # The host commits this observation but drops the response and goes
    # offline. The app must journal it and recover the original request.
    previous = shell("settings get secure show_ime_with_hard_keyboard").strip()
    try:
        shell("settings put secure show_ime_with_hard_keyboard 1")
        start_visit_note()
        # The same draft can be edited directly on the visit. A placeholder
        # alone can no longer tell the technician where this text will go.
        tap("input-note", True)
        wait_keyboard(True)
        field = find("input-note", action=True)
        assert field.get("focused") == "true" and field.get("text") == "Vent"
        label = "Observation · Team note"
        assert label in [n.get("content-desc") for n in field.iter("node")]
        assert find(label).get("text") == label
        shell("input keyevent KEYCODE_BACK")
        wait_keyboard(False)
        tap("More actions")
        tap("Add note")
        wait_keyboard(True)
        # Continue the draft at its natural caret. Sending End here can hide an
        # editor that opens at the beginning of the technician's observation.
        editor = find("Vent")
        assert editor.get("focused") == "true"
        shell("input text","%schecked")
        form_action("Save note", "Vent checked")
        shell("input keyevent KEYCODE_BACK")
        wait_keyboard(False)
        find("Vent checked")
        # A single sample during dismissal can miss the IME reopening.
        assert keyboard_shown() is False, "Keyboard returned after one Back"
        shot("39-visit-note")
        tap("Save note",True)
    finally:
        if previous == "null":
            shell("settings delete secure show_ime_with_hard_keyboard")
        else:
            shell("settings put secure show_ime_with_hard_keyboard",previous)
    banner = "Offline · 1 waiting"
    find(banner)
    cold_day("offline")
    find(banner)
    assert all(n.get("text") != "Review earlier work" for n in screen().iter("node"))
    shot("33-offline-day")
    check_landscape_day(banner)
    tap("Civic Center")
    for label, name in (("Saved job", "87-saved-job"), ("Saved visit", "88-saved-visit")):
        if label == "Saved visit":
            tap("Continue diagnosis", True)
        find(banner, action=True)
        stamp = find(label + " · ", contains=True).get("text")
        assert re.search(r"\d\d:\d\d", stamp), stamp
        shot(name)
        density = int(re.findall(r"density: (\d+)", shell("wm density"))[-1])
        button = saved_sync_button(find(banner, action=True, snapshot=True), banner, stamp, density)
    # Tap the center of the actual control, between the two text runs.
    tap_node(button)
    waiting = find("1 waiting", True, snapshot=True)
    # A closing editor may deliver one last selection or composing-text update.
    # The observation belongs to the queue alone, even after a process restart.
    assert all(n.get("text") != "Saved drafts" for n in waiting), "Queued note returned as a draft"
    tap("Back")
    find("Is the fan running?", True)
    tap("Back")
    find("Continue diagnosis", True)
    tap("Back")
    tap("Library")
    tap("Open manual",True)
    find("Showing the last saved copy. Reconnect to check for updates.",True)
    find("AR-48 operating limits",True)
    shot("34-saved-page")
    shell("input keyevent KEYCODE_BACK")
    find("Search manuals")
    check_saved_pages()
    tap(banner)
    find("AWAITING CONFIRMATION",True)
    find("Vent checked",True)
    with urlopen("http://127.0.0.1:8787/__field/await-offline-poll",timeout=60) as response:
        assert json.load(response)["checked"]
    find("Sync now",action=True)
    find("Vent checked")
    shot("35-pending-note")
    with urlopen("http://127.0.0.1:8787/__field/sync-on-refresh",timeout=5) as response:
        assert response.status == 200
    tap("Sync now")
    replayed = find("All changes sent", snapshot=True)
    assert all(n.get("text") != "Saved drafts" for n in replayed), "Sent note returned as a draft"
    with urlopen("http://127.0.0.1:8787/__field/result",timeout=5) as response:
        assert response.status == 200
    shot("36-replayed")
    shell("input keyevent KEYCODE_BACK")
    tap("Day")
    tap("Civic Center",True)
    find("Continue diagnosis",True)


def check_site_choice():
    find("Create job",action=True)
    wait_keyboard(False)
    find("84 Willow Lane")
    assert not any(n.get("class") == "android.widget.EditText" and n.get("focused") == "true"
                   for n in screen().iter("node")), "Returning from site search refocused the issue"
    wait_keyboard(False)


def check_update():
    for step in ("retire", "disconnect"):
        with urlopen("http://127.0.0.1:8787/__field/"+step, timeout=5) as response:
            assert response.status == 200
        shell("am start -W -n",package+"/com.ductdelta.mobile.MainActivity")
        find("Update DuctDelta")
        find("Check access again",action=True)
        find("1 change waiting to sync · 3 saved drafts")
        find("Latest recorded save",contains=True)
        find("Ask your company administrator for the latest version.")
        for node in screen().iter("node"):
            assert node.get("text") not in ("Open Google Play","1 needs attention")
            assert "Earlier compressor note" not in node.get("text","")
        if step == "retire":
            shot("81-update")
            shell("am force-stop",package)
    for step in ("reconnect","support"):
        with urlopen("http://127.0.0.1:8787/__field/"+step, timeout=5) as response:
            assert response.status == 200
    tap("Check access again")
    tap("1 needs attention",True)
    find("Reported issue\nEarlier compressor note",True)
    shell("am force-stop",package)


def find_job():
    previous = shell("settings get secure show_ime_with_hard_keyboard").strip()
    compact = int(shell("getprop ro.build.version.sdk").strip()) == 35
    try:
        shell("settings put secure show_ime_with_hard_keyboard 1")
        if compact:
            shell("wm size 640x1136")
            shell("wm density 320")
            shell("settings put system font_scale 1.5")
            time.sleep(2)
        tap("Find a job")
        wait_keyboard(True)
        shell("input text","A1850")
        find("1 match")
        find("Opened 1 Jul 2026, 07:00")
        serial = find("Serial number A1850", action=True)
        if compact:
            # A clipped Compose node can exist even below the software keyboard.
            left, top, right, bottom = map(int, re.findall(r"-?\d+", serial.get("bounds")))
            assert bottom - top >= 48 and right > left, serial.attrib
        wait_keyboard(True)
        shot("57-find-job")
        tap("Clear search")
        find("Search by site, address, work order, issue, make, model or serial.")
        assert not any(node.get("text") == "Grove Bakery" for node in screen().iter("node"))
        shot("58-clear-search")
        wait_keyboard(True)
        # Also exercise the padding below the icon, then type without tapping the field.
        shell("input text","A185")
        controls = find("Clear search", action=True, snapshot=True)
        clear = next(node for node in controls if node.get("content-desc") == "Clear search")
        parents = {child: parent for parent in controls for child in parent}
        while clear.get("clickable") != "true":
            clear = parents[clear]
        left, top, right, bottom = map(int, re.findall(r"-?\d+", clear.get("bounds")))
        shell("input tap", (left + right) // 2, top + (bottom - top) * 5 // 6)
        find("Search by site, address, work order, issue, make, model or serial.")
        wait_keyboard(True)
        shell("input text","A1850")
        find("1 match")
        wait_keyboard(True)
        # The visible card starts 14 dp before the title. Its padding must
        # work even when the keyboard covers the lower half of the result.
        title = find("Grove Bakery", action=True)
        left, top, _, bottom = map(int, re.findall(r"-?\d+", title.get("bounds")))
        density = int(re.findall(r"density: (\d+)", shell("wm density"))[-1])
        shell("input tap", left - round(7 * density / 160), (top + bottom) // 2)
        find("Manage job", action=True)
        wait_keyboard(False)
        tap("Back")
        find("A1850")
        find("1 match")
        tap("Grove Bakery",True)
        find("Manage job",action=True)
        tap("Back")
        find("A1850")
        find("1 match")
        tap("Back")
        find("Your day")
    finally:
        if previous == "null":
            shell("settings delete secure show_ime_with_hard_keyboard")
        else:
            shell("settings put secure show_ime_with_hard_keyboard",previous)
        if compact:
            shell("wm size reset")
            shell("wm density reset")
            shell("settings put system font_scale 1.0")
            time.sleep(2)


def check_last_reading():
    find("Last reading · 54 °F", action=True)
    if shell("getprop ro.build.version.sdk").strip() != "35":
        return
    scale = shell("settings get system font_scale").strip()
    try:
        shell("wm size 640x1600")
        shell("wm density 320")
        shell("settings put system font_scale 2.0")
        # Expect the label and the complete quantity on two lines. A
        # trailing separator or a third line for the unit fails this check.
        reading = find("Last reading\n54 °F", action=True)
        left, top, right, bottom = map(int, re.findall(r"-?\d+", reading.get("bounds")))
        assert 0 <= left < right <= 640 and 0 <= top < bottom <= 1600, reading.attrib
        assert 135 <= bottom - top <= 178, reading.attrib
    finally:
        shell("wm size reset")
        shell("wm density reset")
        if scale == "null":
            shell("settings delete system font_scale")
        else:
            shell("settings put system font_scale", scale)
    find("Last reading · 54 °F", action=True)


def check_visit_unit():
    unit = "Aero AR-48. Serial number A1452"
    find(unit)
    if shell("getprop ro.build.version.sdk").strip() != "35":
        return
    scale = shell("settings get system font_scale").strip()

    def toolbar(width, *, separate=False):
        # The short title still announces Diagnosis when it wraps in the
        # middle of a word. Measure it beside the four clickable buttons,
        # each of which can contain a smaller labelled icon.
        nodes = find("Diagnosis", snapshot=True)

        def bounds(node):
            return tuple(map(int, re.findall(r"-?\d+", node.get("bounds"))))

        label = "text" if separate else "content-desc"
        title, = [bounds(n) for n in nodes if n.get(label) == "Diagnosis"]
        assert 0 < title[3] - title[1] <= 96, title
        actions = {}
        for node in nodes:
            if node.get("clickable") != "true" or node.get("enabled") != "true":
                continue
            for child in node.iter("node"):
                name = child.get("content-desc")
                if name in ("Back", "Visit log", "Note", "More actions"):
                    assert name not in actions, name
                    actions[name] = bounds(node)
        for left, top, right, bottom in actions.values():
            assert 0 <= left < right <= width and 0 <= top < bottom <= 1136, actions
            assert min(right - left, bottom - top) >= 96, actions
            if separate:
                assert bottom <= title[1] and 0 <= title[0] < title[2] <= width, (actions, title)
            else:
                assert abs(top + bottom - title[1] - title[3]) <= 2, (actions, title)
        assert actions["Back"][2] <= actions["Visit log"][0]
        if not separate:
            assert actions["Back"][2] <= title[0] < title[2] <= actions["Visit log"][0], (actions, title)
        assert actions["Visit log"][2] <= actions["Note"][0]
        assert actions["Note"][2] <= actions["More actions"][0]

    def label_height(width):
        site = find("Civic Center")
        label = find(unit)
        left, top, right, bottom = map(int, re.findall(r"-?\d+", label.get("bounds")))
        site_bottom = int(re.findall(r"-?\d+", site.get("bounds"))[3])
        assert 0 <= left < right <= width and site_bottom <= top < bottom <= 1136, label.attrib
        return bottom - top

    try:
        # At double text size the fixture still fits in a 280 dp window.
        # Keep that line intact, then narrow the window without changing the font.
        shell("wm size 560x1136")
        shell("wm density 320")
        shell("settings put system font_scale 2.0")
        time.sleep(2)
        single = label_height(560)
        toolbar(560)
        assert 60 <= single <= 90, single
        shell("wm size 496x1136")
        time.sleep(2)
        stacked = label_height(496)
        shot("125-enlarged-visit")
        toolbar(496)
        assert 1.8 * single <= stacked <= 2.2 * single, (single, stacked)
        # A split window can be too narrow even for the short name. The
        # complete title then gets its own row below the full-size buttons.
        shell("wm size 460x1136")
        time.sleep(2)
        toolbar(460, separate=True)
    finally:
        shell("wm size reset")
        shell("wm density reset")
        if scale == "null":
            shell("settings delete system font_scale")
        else:
            shell("settings put system font_scale", scale)
        time.sleep(2)
    find(unit)


def check_issue_exit(edited):
    if shell("getprop ro.build.version.sdk").strip() != "35":
        return
    scale = shell("settings get system font_scale").strip()
    try:
        shell("wm size 640x960")
        shell("wm density 320")
        shell("settings put system font_scale 2.0")
        time.sleep(2)
        tap("Back")
        find("Leave this issue?")
        find("Save the issue and attachments", contains=True)
        shot("94-issue-question")
        # Finish the scroll before checking button sizes. Compose can expose
        # the full label of a control that has only a few pixels in view.
        for _ in range(5):
            try:
                nodes = list(screen().iter("node"))
            except (ET.ParseError, subprocess.CalledProcessError):
                time.sleep(0.5)
                continue
            if issue_choices(nodes, 320):
                shot("95-issue-choices")
                tap("Keep editing")
                find("Back", action=True)
                break
            if not app_nodes(nodes):
                time.sleep(0.5)
                continue
            shell("input swipe 320 710 320 220 380")
            time.sleep(0.5)
        else:
            shot("failed")
            raise AssertionError("Expected all three choices in the issue dialog")
    finally:
        shell("wm size reset")
        shell("wm density reset")
        if scale == "null":
            shell("settings delete system font_scale")
        else:
            shell("settings put system font_scale", scale)
        time.sleep(2)
    assert find("android.widget.EditText").get("text") == edited


def check_reported_issue():
    reported = "Freezer temperature rising"
    field = "android.widget.EditText"
    use = "Use reported issue"
    assert find(field).get("text") == reported
    type_field("%sfast", append=True)
    edited = find(field).get("text")
    if edited != reported + " fast":
        shot("failed-symptom")
        raise AssertionError(edited)
    tap(use,True)
    find(use + "?")
    find(reported,contains=True)
    shot("85-restore-symptom")
    tap("Go back")
    assert find(field).get("text") == edited
    check_issue_exit(edited)
    tap(use,True)
    find(use + "?")
    tap(use)
    assert find(field).get("text") == reported


def check_microphone_denial():
    # A fresh app has no microphone permission. Never select an allow action.
    tap("Record symptom",True)
    for _ in range(10):
        try:
            button = decline_microphone(screen().iter("node"))
        except (ET.ParseError,subprocess.CalledProcessError):
            button = None
        if button is not None:
            tap_node(button)
            break
        time.sleep(0.5)
    else:
        shot("failed")
        raise AssertionError("Missing system microphone permission prompt")
    # Check both choices in the same viewport before a swipe can expose them.
    find("Microphone access is off. You can type instead.")
    actions = ("Open Settings", "Continue without voice")
    visible = find(actions[1], action=True, snapshot=True)
    density = int(re.findall(r"density: (\d+)", shell("wm density"))[-1])
    targets = touch_targets(visible, density, actions)
    assert len(targets) == 2, targets
    shot("84-voice-denied")
    tap(actions[1])
    find("Record symptom")
    assert find("android.widget.EditText").get("text") == "Freezer temperature rising"


def check_photo_zoom(nodes, zoomed):
    # The label is a child of the actionable Compose button.
    for label in ("Reset", "Zoom out"):
        buttons = [
            n for n in nodes if n.get("clickable") == "true"
            and any(label in (child.get("text"), child.get("content-desc")) for child in n.iter("node"))
        ]
        assert len(buttons) == 1, label
        assert buttons[0].get("enabled") == str(zoomed).lower(), label


def check_issue_photo(number, count):
    nodes = find(f"Issue photo {number} of {count}", snapshot=True)
    density = int(re.findall(r"density: (\d+)", shell("wm density"))[-1])
    for label, enabled in [("Previous photo", number > 1), ("Next photo", number < count)]:
        arrows = [n for n in nodes if n.get("content-desc") == label]
        assert len(arrows) == 1, label
        arrow = arrows[0]
        assert arrow.get("enabled") == str(enabled).lower(), (number, label)
        if enabled:
            assert arrow.get("clickable") == "true", label
        x, y, right, bottom = map(int, re.findall(r"-?\d+", arrow.get("bounds")))
        assert min(right - x, bottom - y) >= round(48 * density / 160), label


def turn_issue_photo(number, count):
    """An open private image must still work if the connection drops."""
    if shell("getprop ro.build.version.sdk").strip() != "35":
        return
    rotation = shell("wm user-rotation").strip()
    assert re.fullmatch(r"free|lock [0-3]", rotation), rotation
    scale = shell("settings get system font_scale").strip()
    check_control("disconnect", connected=False)
    try:
        for turn in (1, 0):
            shell("wm user-rotation lock", turn)
            time.sleep(2)
            find("Zoom in", action=True)
            assert screen().get("rotation") == str(turn)
            check_issue_photo(number, count)
            if turn == 1:
                shot("123-landscape-photo")
        # Updating font size can replace the dialog window. Do not lose
        # the loaded image or need another authenticated read.
        shell("settings put system font_scale 2.0")
        time.sleep(2)
        find("Zoom in", action=True)
        check_issue_photo(number, count)
    finally:
        check_control("reconnect", connected=True)
        shell("wm user-rotation", rotation)
        if scale == "null":
            shell("settings delete system font_scale")
        else:
            shell("settings put system font_scale", scale)
        time.sleep(2)
    find("Zoom in", action=True)
    check_issue_photo(number, count)


def retry_private_photo():
    """Navigate offline, then recover the selected page with one tap in landscape."""
    from android_controls import photo_retry_fits
    if shell("getprop ro.build.version.sdk").strip() != "35":
        return
    rotation = shell("wm user-rotation").strip()
    assert re.fullmatch(r"free|lock [0-3]", rotation), rotation
    scale = shell("settings get system font_scale").strip()
    density = int(re.findall(r"density: (\d+)", shell("wm density"))[-1])
    assert "Override" not in shell("wm size")
    try:
        check_control("disconnect", connected=False)
        try:
            tap("Previous photo")
            find("Try again")
            # Keep the current density. Changing it can recreate the whole activity.
            shell("settings put system font_scale 2.0")
            shell("wm size", f"{round(320*density/160)}x{round(568*density/160)}")
            time.sleep(2)
            find("Try again")
            shell("wm user-rotation lock 1")
            time.sleep(2)
            find("Connect to the internet to open this photo.")
            check_issue_photo(1, 2)
            frame = screen()
            shot("129-photo-retry")
            assert frame.get("rotation") == "1"
            assert photo_retry_fits(frame.iter("node"), density), "Clipped landscape photo controls"
        finally:
            check_control("reconnect", connected=True)
        tap("Try again")
        find("Zoom in", action=True)
        check_issue_photo(1, 2)
        tap("Next photo")
        find("Zoom in", action=True)
        check_issue_photo(2, 2)
    finally:
        shell("wm user-rotation", rotation)
        shell("wm size reset")
        if scale == "null":
            shell("settings delete system font_scale")
        else:
            shell("settings put system font_scale", scale)
        time.sleep(2)


def enlarge_issue_photo(number, count):
    """A draft can open on a different thumbnail from the page under review."""
    scale = shell("settings get system font_scale").strip()
    try:
        shell("settings put system font_scale 2.0")
        time.sleep(2)
        nodes = find("Zoom in", action=True, snapshot=True)
        check_issue_photo(number, count)
        shot("124-enlarged-photo")
        check_photo_zoom(nodes, zoomed=False)
        # At 320 dpi the 22 sp line is at most 88 pixels tall, even on
        # Android versions that scale all text linearly.
        for label in ("Reset", "Done"):
            text, = [n for n in nodes if n.get("text") == label]
            left, top, right, bottom = map(int, re.findall(r"-?\d+", text.get("bounds")))
            assert 0 <= left < right <= 640 and 44 < bottom - top <= 88, (label, text.get("bounds"))
    finally:
        if scale == "null":
            shell("settings delete system font_scale")
        else:
            shell("settings put system font_scale", scale)
        time.sleep(2)
    check_issue_photo(number, count)


def enlarged_photo_actions():
    """Both ways to add a photo should fit above Start diagnosis at 200%."""
    scale = shell("settings get system font_scale").strip()
    try:
        shell("settings put system font_scale 2.0")
        time.sleep(2)
        names = ("Take photo", "Choose photo")
        boxes = {}
        for attempt in range(10):
            try:
                nodes = app_nodes(screen().iter("node"))
            except (ET.ParseError, subprocess.CalledProcessError):
                time.sleep(0.5)
                continue
            boxes = touch_targets(nodes, 320, names)
            # A clipped two-line button can still be taller than 48 dp.
            # Leave room below both controls for three-button navigation.
            if len(boxes) == len(names) and boxes[names[1]][3] <= 1136 - 96:
                break
            if nodes and attempt < 9:
                # Use the page margin, clear of Record symptom and the editor.
                shell("input swipe 24 756 24 510 380")
                time.sleep(0.5)
        shot("126-photo-sources")
        assert set(boxes) == set(names), boxes
        first, second = (boxes[name] for name in names)
        assert second[1] >= first[3] + 14, boxes
        assert first[0::2] == second[0::2], boxes
        assert first[2] - first[0] >= 480, boxes
        assert second[3] <= 1136 - 96, boxes
    finally:
        if scale == "null":
            shell("settings delete system font_scale")
        else:
            shell("settings put system font_scale", scale)
        time.sleep(2)


def compact_issue_photos():
    import picker
    picker.album(adb,shell)
    try:
        shell("wm size 640x1136")
        shell("wm density 320")
        time.sleep(2)
        enlarged_photo_actions()
        # Verify the preview before any subsequent swipe for Choose photo.
        for number,index in enumerate((0,1,0),start=1):
            tap("Choose photo",True)
            picker.pick(index,screen,tap_node,shot)
            find("Review issue photo")
            tap("Use photo",True)
            label = "Open Issue photo" + ("" if number == 1 else f" {number} of {number}")
            find(label,action=True)
            remove = f"Remove photo {number}"
            find(remove,action=True)
            shot(f"{51+number}-issue-preview")
            picker.verify_preview(screen,[label,remove,"Start diagnosis"])
        tap("Open Issue photo 3 of 3")
        check_issue_photo(3, 3)
        tap("Zoom in")
        shot("55-issue-zoom")
        tap("Previous photo")
        check_issue_photo(2, 3)
        find("Zoom in")
        enlarge_issue_photo(2, 3)
        tap("Next photo")
        check_issue_photo(3, 3)
        tap("Done")
        tap("Remove photo 3")
        find("Open Issue photo 2 of 2",action=True)
        shot("56-issue-removed")
        tap("Remove photo 2")
        find("Open Issue photo",action=True)
        tap("Remove photo 1")
    finally:
        shell("wm size reset")
        shell("wm density reset")
        time.sleep(2)
    sizes = re.findall(r"(\d+)x(\d+)",shell("wm size"))
    width,height = map(int,sizes[-1])
    shell("input swipe",width//2,height//3,width//2,height*3//4,380)


def check_repair_fields():
    sdk = int(shell("getprop ro.build.version.sdk").strip())
    compact = sdk == 35
    previous = shell("settings get secure show_ime_with_hard_keyboard").strip()
    try:
        if compact:
            shell("settings put secure show_ime_with_hard_keyboard 1")
            shell("wm size 640x1136")
            shell("wm density 320")
            shell("settings put system font_scale 1.5")
            time.sleep(2)
        tap("Confirm and close")
        if compact:
            wait_keyboard(True)
        find("Enter the confirmed cause.")
        find("Confirm and close",action=True)
        shot("71-repair-errors")
        # Compose can place the accessible name on a parent of the editor.
        # Type without tapping anything, then verify which warning disappeared.
        shell("input text","Loose%swire")
        entered = find("Loose wire")
        assert entered.get("class") == "android.widget.EditText" and entered.get("focused") == "true"
        assert not any(node.get("text") == "Enter the confirmed cause." for node in screen().iter("node"))
        if keyboard_shown():
            shell("input keyevent KEYCODE_BACK")
            wait_keyboard(False)
    finally:
        if compact:
            if previous == "null":
                shell("settings delete secure show_ime_with_hard_keyboard")
            else:
                shell("settings put secure show_ime_with_hard_keyboard",previous)
            shell("wm size reset")
            shell("wm density reset")
            shell("settings put system font_scale 1.0")
            time.sleep(2)
    if sdk >= 35:
        check_fault_codes()


def check_fault_codes():
    tap("Fault codes",True)
    # Match the editor itself, not the field label or disclosure button.
    editor = find("input-pendingCode",True)
    tap_node(editor)
    code = "w" * 40
    shell("input text",code + "e")
    warning = "Use up to 40 characters per uppercase code."
    find(warning)
    shell("input keyevent KEYCODE_ENTER")
    find(warning)
    shot("74-code-limit")
    shell("input keyevent KEYCODE_MOVE_END")
    shell("input keyevent KEYCODE_DEL")
    assert find(code).get("focused") == "true"
    shell("input keyevent KEYCODE_ENTER")
    if keyboard_shown():
        shell("input keyevent KEYCODE_BACK")
        wait_keyboard(False)
    find("Remove code 1",action=True)
    find(code.upper())
    find("Next code")
    find("input-pendingCode")
    shot("75-code-added")
    tap("Remove code 1")
    find("input-pendingCode",True)
    assert not any(n.get("text") == "Remove code 1" for n in screen().iter("node"))


def form_action(action, value):
    height = int(re.findall(r"\d+x(\d+)", shell("wm size"))[-1])
    density = int(re.findall(r"density: (\d+)", shell("wm density"))[-1])
    try:
        target = keyboard_target(
            lambda: find(action, action=True, snapshot=True), action, value, height, density,
        )
    except AssertionError:
        shot("failed-form-keyboard")
        raise
    wait_keyboard(True)
    print(action, "keyboard target", target.get("bounds"), "height", height, "density", density)
    return target


def check_report_actions():
    nodes = find("Cancel", action=True, snapshot=True)
    density = int(re.findall(r"density: (\d+)", shell("wm density"))[-1]) / 160

    def target(label):
        button, = [node for node in nodes if node.get("clickable") == "true"
                   and any(child.get("text") == label for child in node.iter("node"))]
        assert button.get("enabled") == "true"
        text, = [child for child in button.iter("node") if child.get("text") == label]
        left, top, right, bottom = map(int, re.findall(r"-?\d+", button.get("bounds")))
        _, start, _, end = map(int, re.findall(r"-?\d+", text.get("bounds")))
        assert min(right - left, bottom - top) >= 48 * density - 1
        # Even at 200% a single line fits in 41 dp. Check the text as
        # well as the button so a lone letter on line two fails this test.
        assert top <= start < end <= bottom and end - start <= 41 * density, (label, start, end)
        return left, top, right, bottom

    cancel, save = target("Cancel"), target("Save edits")
    assert cancel[3] - cancel[1] == save[3] - save[1], (cancel, save)
    assert max(save[0] - cancel[2], save[1] - cancel[3]) >= 8 * density - 1, (cancel, save)


def save_report_edit(suffix):
    tap("Edit report",True)
    find("Confirmed cause",True)
    previous = shell("settings get secure show_ime_with_hard_keyboard").strip()
    compact = suffix == "at filter" and int(shell("getprop ro.build.version.sdk").strip()) == 35
    try:
        shell("settings put secure show_ime_with_hard_keyboard 1")
        if compact:
            shell("wm size 640x1136")
            shell("wm density 320")
            shell("settings put system font_scale 1.5")
            time.sleep(2)
        tap("input-root_cause",True)
        wait_keyboard(True)
        cause = "Restricted airflow" if suffix == "at filter" else "Restricted airflow at filter"
        try:
            append_report_cause(lambda: find("input-root_cause", action=True), shell, cause, suffix)
        except AssertionError:
            shot("failed-report-cause")
            raise
        target = form_action("Save edits", cause + " " + suffix)
        if suffix == "at filter":
            shot("45-typing-report")
            shell("input keyevent KEYCODE_BACK")
            wait_keyboard(False)
            tap("input-action",True)
            form_action("Save edits", "Replaced the return air filter.")
            full = "Work performed · Customer update"
            field = find("input-action",action=True)
            assert field.get("focused") == "true"
            assert full in [node.get("content-desc") for node in field.iter("node")]
            cue = find("Customer update",contains=True)
            assert cue.get("text") == ("Customer update" if compact else full)
            shell("input keyevent KEYCODE_BACK")
            wait_keyboard(False)
            tap("Cancel")
            find("Discard report edits?")
            tap("Keep editing")
            find("Save edits",action=True)
            check_report_actions()
            shot("46-report-actions")
            tap("Save edits")
        else:
            # Submit once, without dismissing the keyboard or retrying a tap.
            shot("97-report-keyboard")
            tap_node(target)
        find("Save edits?")
        # On the small display at 150% the preview must leave both choices
        # in reach before the technician scrolls through the detail.
        find("Go back", action=True)
        submit = find("Save edits", action=True)
        if suffix == "at filter":
            find("Check your changes before sending.")
            shot("110-report-review")
        tap_node(submit)
        if compact:
            find("Service report")
    finally:
        if previous == "null":
            shell("settings delete secure show_ime_with_hard_keyboard")
        else:
            shell("settings put secure show_ime_with_hard_keyboard",previous)
        if compact:
            shell("wm size reset")
            shell("wm density reset")
            shell("settings put system font_scale 1.0")
            time.sleep(2)


adb("reverse","tcp:8787","tcp:8787")
shell("input keyevent KEYCODE_WAKEUP")
shell("wm dismiss-keyguard")
if int(shell("getprop ro.build.version.sdk").strip()) == 35:
    dark_system_sign_in()
    compact_sign_in()
shell("pm clear",package)
shell("am start -W -n",package+"/com.ductdelta.mobile.MainActivity")
find("Send code")
find("Welcome back")
find("DuctDelta")
find("We’ll email you a six-digit code.")
# A partially clipped privacy link can still expose its entire label.
# Dismiss the keyboard if it opened on launch. Never scroll to the links.
if keyboard_shown():
    shell("input keyevent KEYCODE_BACK")
    wait_keyboard(False)
actions = ("No invite or code?", "Data & privacy")
density = int(re.findall(r"density: (\d+)", shell("wm density"))[-1])
targets = touch_targets(find(actions[1], action=True, snapshot=True), density, actions)
shot("01-login")
assert set(targets) == set(actions), targets
reopen_field("alex")
type_field("@example.tes",append=True)
tap("Send code",True)
find("Verify & sign in")
type_field("12")
tap("Change email",True)
address = find("android.widget.EditText",action=True)
assert address.get("text") == "alex@example.tes"
type_field("t",append=True)
tap("Send code",True)
find("Verify & sign in")
find("alex@example.test")
assert find("android.widget.EditText",action=True).get("text") in ("", "6 digits")
reopen_field("654")
tap("android.widget.EditText")
shell("input keyevent KEYCODE_MOVE_END")
shell("input text","321")
# Bring the warning back into view on short screens without dismissing the keypad.
shell("input swipe 400 280 400 860 380")
rejection = ("Enter the newest code sent to the address above.","Try the latest code.")
for attempt in range(8):
    if any(node.get("text") in rejection for node in screen().iter("node")):
        break
    time.sleep(0.5)
else:
    shot("failed")
    raise AssertionError("Missing code rejection")
find("alex@example.test")
code = find("android.widget.EditText",action=True)
assert code.get("focused") == "true" and code.get("text") in ("", "6 digits")
shot("31-code-rejected")
# Type directly, without tapping again or deleting the rejected digits.
shell("input text","123456")
find("Your day")
find("Civic Center")
find("Open profile")
shot("02-day")
cold_saved_day()
find_job()
tap("Continue visit",True)
check_visit_unit()
find("Enter reading",True)
tap("View issue photo 1 of 2",True)
find("Zoom in")
check_issue_photo(1, 2)
tap("Next photo")
check_issue_photo(2, 2)
find("Zoom in")
shot("24-evidence")
turn_issue_photo(2, 2)
retry_private_photo()
tap("Previous photo")
check_issue_photo(1, 2)
find("Zoom in")
tap("Done")
# Wait until the dialog window has relinquished back handling.
find("Diagnosis")
tap("Back")
tap("Civic Center",True)
find("Continue diagnosis",True)
find("Open in Maps",action=True)
shot("03-work-order")
tap("Copy address")
find("Address copied")
wait_for_clipboard(shell, time.sleep)
tap("Continue diagnosis")
# Read the first viewport. Looking up a later row with scroll=True would hide a clipped action.
reading_actions = ("Enter reading", "Skip or report a concern")
first_step = find(reading_actions[0], action=True, snapshot=True)
shot("04-visit")
density = int(re.findall(r"density: (\d+)", shell("wm density"))[-1])
reachable = touch_targets(first_step, density, reading_actions)
assert len(reachable) == 2, reachable
assert reachable[reading_actions[0]][3] <= reachable[reading_actions[1]][1], reachable
tap("Visit log")
find("DIAGNOSIS ACTIVE · READ ONLY",True)
find("Current unit · Aero · AR-48 · A1452",True)
assert all(n.get("content-desc") not in ("Note","More actions") for n in screen().iter("node"))
shot("47-visit-log")
tap("Back")
tap("Enter reading",True)
tap("5")
tap("4")
tap("4")
tap("4")
over_limit = find("5444", snapshot=True)
assert any("Check value and unit" in n.get("content-desc","") for n in over_limit)
fahrenheit_limits = "Entry limits are -459.67 to 2500 °F."
find(fahrenheit_limits)
key_bounds = find("4", action=True).get("bounds")
shot("96-meter-correction")
tap("°C")
celsius = find("Entry limits are -273.15 to 1370 °C.", snapshot=True)
assert any(n.get("text") == "5444" for n in celsius)
assert not any(n.get("text") == fahrenheit_limits for n in celsius)
assert find("4", action=True).get("bounds") == key_bounds
shot("111-meter-celsius")
tap("°F")
find(fahrenheit_limits)
tap("Delete last digit")
find("544")
tap("Delete last digit")
corrected = find("54", snapshot=True)
assert not any("Check value and unit" in n.get("content-desc","") for n in corrected)
assert not any(n.get("text") == fahrenheit_limits for n in corrected)
assert find("4", action=True).get("bounds") == key_bounds
find("Save reading",True)
shot("05-reading")
if int(shell("getprop ro.build.version.sdk").strip()) == 35:
    online = compact_meter()
    check_control("disconnect", connected=False)
    shell("input keyevent 4")
    tap("Enter reading", True)
    status = "Offline · Viewing saved work"
    find(status, action=True)
    assert compact_meter(offline=status) == online, "Losing service moved the keys"
    tap(status)
    check_local_reading("Offline · Changes are saved on this phone.", "116-local-reading")
    check_control("reconnect", connected=True)
    tap("Refresh")
    check_local_reading("Connected to Brightline Mechanical", "117-connected-draft")
    tap("Back")
else:
    shell("input keyevent 4")
    tap("Enter reading",True)
find("54")
tap("Save reading",True)
find("Is the fan running?")
# The first screen must include two equal choices and a full safety action.
concern = "Skip or report a concern"
answers = find(concern, action=True, snapshot=True)
density = int(re.findall(r"density: (\d+)", shell("wm density"))[-1])
targets = touch_targets(answers, density, ("Yes", "No", concern))
assert len(targets) == 3, targets
yes, no, report = (targets[label] for label in ("Yes", "No", concern))
assert abs((yes[2] - yes[0]) - (no[2] - no[0])) <= 1 and yes[2] < no[0], targets
assert yes[1] == no[1] and yes[3] == no[3] < report[1], targets
shot("06-next-step")
check_last_reading()
tap("Ask a lead",True)
find("Choose a lead")
shot("07-help")
shell("input keyevent 4")
find("Is the fan running?",True)
lost_note_receipt()
tap("Leave a follow-up",True)
find("Why is this open?",True)
shot("08-follow-up")
tap("Choose update date", True)
find("android:id/button1")
shot("109-update-date")
shell("input keyevent 4")
find("Choose update date", action=True)
assert not re.search(r"\d", find("input-update_by").get("text", "")), "Cancel changed the date"
shell("input keyevent 4")
tap("Aero · AR-48 · A1452",True)
find("View nameplate",True)
shot("09-equipment")
tap("View nameplate")
tap("Zoom in")
check_photo_zoom(find("Reset", action=True, snapshot=True), zoomed=True)
shot("23-zoom")
tap("Reset")
check_photo_zoom(find("Zoom in", action=True, snapshot=True), zoomed=False)
tap("Done")
tap("Unit manuals",True)
find("Aero AR-48")
find("Open manual",True)
shot("32-unit-manual")
tap("Open manual")
find("Manual page")
find("AR-48 operating limits",True)
shell("input keyevent KEYCODE_BACK")
find("Aero AR-48")
shell("input keyevent KEYCODE_BACK")
find("View report",True)
tap("View report")
find("After · 54 °F",True)
shot("10-report")
find("FL-12 · Quantity 1",True)
handoff = reveal_copy_action(find, shell, "Copy customer update", 60)
assert not any("Copy office notes" in (node.get("text"), node.get("content-desc")) for node in handoff)
shot("107-customer-update")
reveal_copy_action(find, shell, "Copy customer update", 60)
tap("Copy customer update")
find("Customer update copied", True)
wait_for_clipboard(shell, time.sleep)
tap("Office notes", True)
reveal_copy_action(find, shell, "Copy office notes", 50)
shot("108-office-notes")
tap("Copy office notes")
receipt = find("Office notes copied", True, snapshot=True)
assert not any(node.get("text") == "Customer update copied" for node in receipt)
wait_for_clipboard(shell, time.sleep)
tap("Visit log",True)
find("Can’t reach it",True)
find("Locked door to PANEL_A.",True)
shot("98-skip-note")
find("RTU_2 is set to COOL.",True)
shell("input keyevent KEYCODE_BACK")
find("Service report")
tap("Edit report",True)
find("Confirmed cause",True)
shot("11-edit")
shell("input keyevent 4")
find("Restricted airflow")
save_report_edit("at filter")
find("Service report")
find("Restricted airflow at filter")
shot("29-report-saved")
save_report_edit("Conflict")
find("Report changed")
find("Copy edits",True,action=True)
shot("30-report-conflict")
latest_action = "Office checked the replacement filter."
find(latest_action,True,contains=True)
tap("View latest report",True)
find("Service report")
find(latest_action,True)
shell("input keyevent 4")
find("View report",True)
shell("input keyevent 4")
find("Continue diagnosis",True)
shell("input keyevent 4")
tap("New job")
find("Create job",True)
shot("12-new")
previous = shell("settings get secure show_ime_with_hard_keyboard").strip()
try:
    shell("settings put secure show_ime_with_hard_keyboard 1")
    tap("android.widget.EditText")
    wait_keyboard(True)
    shell("input text","Check%sfan%scoil")
    form_action("Create job", "Check fan coil")
    shot("48-job-keyboard")
    shell("input keyevent KEYCODE_BACK")
    wait_keyboard(False)
finally:
    if previous == "null":
        shell("settings delete secure show_ime_with_hard_keyboard")
    else:
        shell("settings put secure show_ime_with_hard_keyboard",previous)
find("Draft saved on this phone")
tap("Choose a site",True)
find("32 Grove Street",True)
find("84 Willow Lane",True)
shot("61-sites")
type_field("Willow")
tap("Search sites")
find("84 Willow Lane",True)
assert not any(node.get("text") == "32 Grove Street" for node in screen().iter("node"))
tap("Grove Bakery",True)
# Selecting a site should show the chosen address without a swipe through
# a keyboard or another search. Check the reported issue after restoring.
check_site_choice()
find("Change site",True,action=True)
shot("62-site-picked")
tap("Change site",True)
find("32 Grove Street",True)
tap("Back")
check_site_choice()
tap("Back")
tap("Profile")
tap("Sign out",True)
find("Sign out of DuctDelta?")
find("Saved drafts",True,action=True)
shot("50-draft-warning")
tap("Saved drafts")
find("Grove Bakery",True)
assert not any("Check fan coil" in node.get("text","") for node in screen().iter("node"))
shot("63-draft-label")
tap("Discard draft, New job, Grove Bakery",True)
find("Discard draft?")
find("Grove Bakery",contains=True)
shot("80-draft-choice")
tap("Go back")
find("Grove Bakery")
tap("Edit report",True)
find("Report changed",True)
find("Copy edits",True,action=True)
shot("70-reopened-edit")
tap("Back")
find("Saved drafts")
tap("New job",True)
find("Check fan coil")
tap("Start over",True)
find("Keep draft",action=True)
shot("51-keep-draft")
tap("Keep draft")
tap("Start over",True)
tap("Discard draft")
find("Drafts stay on this phone",True)
tap("Back")
find("Saved drafts")
tap("Back")
tap("Day")
tap("Choose job",True)
find("WO-1050 · Grove Bakery")
shot("27-job-picker")
tap("WO-1050 · Grove Bakery")
tap("Manage job")
find("Cancel job")
shot("28-job-actions")
tap("Keep working")
tap("Record repair",True)
find("Symptom",True)
type_field("Fan%sstopped")
find("Fan stopped")
check_repair_fields()
tap("Back")
find("Resume repair draft",True)
tap("Start diagnosis",True)
find("Confirm the symptom",True)
shot("21-issue")
check_reported_issue()
check_microphone_denial()
if os.getenv("GITHUB_ACTIONS") == "true" and int(shell("getprop ro.build.version.sdk").strip()) == 35:
    compact_issue_photos()
previous = shell("settings get secure show_ime_with_hard_keyboard").strip()
try:
    shell("settings put secure show_ime_with_hard_keyboard 1")
    tap("android.widget.EditText")
    wait_keyboard(True)
    target = form_action("Start diagnosis", "Freezer temperature rising")
    shot("49-issue-keyboard")
    tap_node(target)
    wait_keyboard(False)
finally:
    if previous == "null":
        shell("settings delete secure show_ime_with_hard_keyboard")
    else:
        shell("settings put secure show_ime_with_hard_keyboard",previous)
waiting = find("Searching the manual…", True, snapshot=True)
assert not any(n.get("text") == "Is the freezer display lit?" for n in waiting)
shot("92-live-progress")
with urlopen("http://127.0.0.1:8787/__field/release-check", timeout=5) as response:
    assert json.load(response) == {"streaming": True}
started = find("Is the freezer display lit?", True, snapshot=True)
assert not any(n.get("text") == "Outdated notification" for n in started)
shot("22-started")
# Viewing the reasons alone must not draft or submit a response.
tap("Skip or report a concern", True)
find("Why can’t you do this check?", True)
find("Can’t reach it", True)
tap("Report a concern", True)
find("What’s wrong with the guidance?", True)
report_options = find("Unsafe suggestion", True, snapshot=True)
assert not any(n.get("text") == "Can’t reach it" for n in report_options)
shot("99-step-options")
# Select a safety concern but do not submit it. The end review must
# distinguish that unsent choice from the technician’s repair report.
tap("Unsafe suggestion", True)
find("No lead is notified.", True, contains=True)
find("Stop and report safety concern", True, action=True)
tap("More actions")
tap("Earlier repair draft",True)
find("Fan stopped",True,contains=True)
find("Loose wire",True,contains=True)
find("Use earlier draft",True,action=True)
assert not any(node.get("text")=="Confirm and close" for node in screen().iter("node"))
shot("65-earlier-repair")
tap("Use earlier draft")
find("Use earlier draft?")
tap("Use earlier draft")
find("Freezer temperature rising",True)
assert find("android.widget.EditText",True).get("text")=="Fan stopped"
shot("66-carried-symptom")
tap("Back")
find("Is the freezer display lit?",True)
shell("input keyevent 4")
find("Continue diagnosis",True)
tap("Continue diagnosis")
find("Is the freezer display lit?",True)
tap("Contacted a lead",True)
find("End and discard drafts",True,action=True)
tap("End note",True)
shell("input text","Called%sSam")
time.sleep(0.6)
if keyboard_shown():
    shell("input keyevent KEYCODE_BACK")
    wait_keyboard(False)
tap("End and discard drafts",True)
find("End and discard drafts?")
find("repair report",contains=True)
find("Your safety concern won’t be sent.", contains=True)
shot("67-end-warning")
tap("Go back")
find("Called Sam",True)
tap("End and discard drafts",True)
find("End and discard drafts?")
tap("End and discard drafts")
find("View visit log",True,action=True)
find("Contacted a lead · 1 step",True,contains=True)
shot("68-ended-job")
find("View visit log",True,action=True)
tap("View visit log")
find("DIAGNOSIS ENDED · READ ONLY",True)
find("A1850",True,contains=True)
find("Called Sam",True)
assert not any(n.get("text") in ("More actions","End diagnosis","Correct") for n in screen().iter("node"))
shot("69-ended-log")
shell("input keyevent 4")
find("Start diagnosis",True)
shell("input keyevent 4")
tap("Library")
find("Search manuals",True)
shot("13-library")
tap("Open manual",True)
# Library also shows page previews. Wait for the reader before checking page 2.
find("Manual page")
find("PAGE 2 · OTHER · TEXT SAVED",True)
find("AR-48 operating limits",True)
shot("26-open-manual")
shell("input keyevent 4")
find("Search manuals",True)
reopen_field("fan",replacement="E7")
tap("Outdoor fan overload",True)
find("Check the unit model before using this table.",True)
shot("17-manual")
tap("Previous page",True)
find("Supply air specifications",True)
shell("input keyevent 4")
find("E7")
find("Outdoor fan overload",True)
tap("Profile")
find("Saved drafts",True)
shot("14-profile")
tap("Signed-in devices",True)
find("07:01:39",True,contains=True)
shot("37-devices")
tap("Chrome on Windows",True)
find("Sign this device out?")
find("07:01:39",contains=True)
tap("Keep signed in",True)
tap("Chrome on Windows",True)
tap("Sign it out",True)
find("Too many requests. Review this device before trying again.")
find("Keep signed in",True,action=True)
shot("38-confirm-device")
tap("Sign it out",True)
find("Chrome on Windows signed out.")
find("07:01:09",True,contains=True)
shell("input keyevent 4")
find("Saved drafts",True,action=True)
shell("am start -W -a android.intent.action.VIEW -d ductdelta-preview://profile/about",package)
find("Android · 2.0.0",True)
find("DuctDelta")
assert re.fullmatch(r"Build [0-9]+",find("Build ",contains=True).get("text"))
shot("25-link")
tap("Data & privacy",True)
find("Your work account")
shot("59-data-use")
find("Your choices",True)
tap("Done")
tap("Geist font license",True)
find("SIL Open Font License",True,contains=True)
shell("input keyevent 4")
find("Saved drafts",True,action=True)
tap("Day")
find("Your day")
shell("wm size 640x1136")
shell("wm density 320")
time.sleep(2)
find("Your day")
shot("15-compact")
shell("settings put system font_scale 1.5")
time.sleep(2)
find("Your day")
# On the small portrait phone, History shares the toolbar at 150% text.
history = find("History", action=True)
search = find("Find a job", action=True)
_, h_top, _, h_bottom = map(int, re.findall(r"-?\d+", history.get("bounds")))
_, s_top, _, s_bottom = map(int, re.findall(r"-?\d+", search.get("bounds")))
assert s_top <= (h_top + h_bottom) // 2 <= s_bottom
# The complete current step must clear the pinned action, including at
# 150% text. At this 320 dpi override, 16 pixels are 8 dp.
preview = find("Is the fan running?", action=True, contains=True)
resume = find("Continue visit", action=True)
_, _, _, preview_bottom = map(int, re.findall(r"-?\d+", preview.get("bounds")))
_, action_top, _, _ = map(int, re.findall(r"-?\d+", resume.get("bounds")))
assert preview_bottom + 16 <= action_top, (preview.attrib, resume.attrib)
# The saved time can scroll into view. Do not show a slice of its first line
# between the question and the pinned action on first arrival.
for row in find("Continue visit", action=True, snapshot=True):
    if row.get("text", "").startswith("Saved "):
        _, top, _, bottom = map(int, re.findall(r"-?\d+", row.get("bounds")))
        if preview_bottom <= top < action_top and bottom > top:
            assert min(bottom, action_top) - top >= 28, row.attrib
shot("16-large-text")
tap("History")
find("1 visit")
find("Closed 16 Apr 2026, 09:15")
find("Serial number A1452")
find("120 Market Street")
shot("60-history")
tap("Civic Center")
find("Service report")
tap("Back")
find("1 visit")
find("Closed 16 Apr 2026, 09:15")
tap("Back")
find("Your day")
check_safety_stop()
check_lead_reply()


def inspect_matching_unit(*, enlarged):
    shell("am start -W -n",package+"/com.ductdelta.mobile.MainActivity")
    tap("4 need attention",True)
    tap("Review latest job",True)
    tap("Review matching unit",True)
    find("310 Market Street",True)
    find("312 Market Street",True)
    find("Different model. Check the nameplate before continuing.",True)
    if not enlarged:
        shot("76-unit-match")
    find("Repair to review".upper(),True)
    find("Loose bracket",True,contains=True)
    find("BR-10",True,contains=True)
    find("Use existing unit",True,action=True)
    if not enlarged:
        shot("77-held-repair")
    tap("Use existing unit")
    find("Use existing unit?")
    find("The site and model differ from your entry.",contains=True)
    find("312 Market Street",contains=True)
    find("S/N T-7021",contains=True)
    # The technician can back out without scrolling past the warning.
    find("Go back",action=True)
    find("Use existing unit",action=True)
    if not enlarged:
        shot("79-confirm-equipment")
    tap("Go back")
    find("Use existing unit",action=True)


# Exercise the actual earlier database schema after the normal clean-install tour.
if int(shell("getprop ro.build.version.sdk").strip()) >= 36:
    import upgrade
    shell("am force-stop",package)
    shell("wm size reset")
    shell("wm density reset")
    shell("settings put system font_scale 1.0")
    upgrade.install()
    shell("am start -W -n",package+"/com.ductdelta.mobile.MainActivity")
    tap("Review earlier work",True)
    find("Move and sync",True)
    shot("18-upgrade")
    tap("Move and sync")
    find("Move and sync?")
    tap("Move and sync")
    find("Reported issue\nEarlier compressor note",True)
    shot("19-recovered")
    tap("Review visit photo",True)
    find("Open full image",True,action=True)
    shot("72-review-upload")
    find("Open full image",True,action=True)
    tap("Open full image")
    tap("Zoom in")
    shot("73-zoom-upload")
    tap("Done")
    tap("Try again",True)
    width,height = map(int,re.findall(r"(\d+)x(\d+)",shell("wm size"))[-1])
    for _ in range(3):
        shell("input swipe",width//2,height//3,width//2,height*3//4,380)
    find("4 need attention")
    shell("am force-stop",package)
    try:
        shell("wm size 640x1136")
        shell("wm density 320")
        shell("settings put system font_scale 2.0")
        time.sleep(2)
        inspect_matching_unit(enlarged=True)
    finally:
        shell("am force-stop",package)
        shell("wm size reset")
        shell("wm density reset")
        shell("settings put system font_scale 1.0")
    # The cancelled match must reopen with the same report and part.
    inspect_matching_unit(enlarged=False)
    tap("Use existing unit")
    find("Use existing unit?")
    tap("Use existing unit")
    tap("Resume repair draft",True)
    find("Loose bracket",True)
    find("Replaced bracket",True)
    shot("78-recovered-repair")
    shell("am force-stop",package)
    with urlopen("http://127.0.0.1:8787/__field/hold-account",timeout=5) as response:
        assert response.status == 200
    try:
        shell("am start -W -n",package+"/com.ductdelta.mobile.MainActivity")
        find("Checking access and saved work…")
        assert not any(n.get("text") in ("Send code","Your day","1 needs attention")
                       for n in screen().iter("node"))
        shot("82-starting")
    finally:
        with urlopen("http://127.0.0.1:8787/__field/resume-account",timeout=5) as response:
            assert response.status == 200
    tap("1 needs attention",True)
    find("Reported issue\nEarlier compressor note",True)
    tap("Saved drafts",True)
    find("No site selected",True)
    assert not any("Earlier compressor note" in node.get("text","") for node in screen().iter("node"))
    # The earlier edit survives beside the new job and recovered repair.
    find("Edit report")
    find("Repair report")
    shot("20-drafts")
    tap("New job",True)
    find("Earlier compressor note",True)
    shell("am force-stop",package)
    check_update()
    upgrade.check()
