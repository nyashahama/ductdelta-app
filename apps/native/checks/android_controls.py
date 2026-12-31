"""Keep walkthrough interactions inside the isolated native preview."""

import re

package = "com.ductdelta.mobile.nativepreview"


def start_after_theme_change(shell):
    """Let Android 15 finish notifying the launcher before opening the preview."""
    shell("am wait-for-broadcast-barrier --flush-broadcast-loopers --flush-application-threads")
    activity = package + "/com.ductdelta.mobile.MainActivity"
    start = shell("am start -W -n", activity)
    lines = start.splitlines()
    assert "Status: ok" in lines and "Activity: " + activity in lines, start


def launch_timings(start, log):
    """Compare a cold start's first frame and the new process's ready draw."""
    fields = dict(re.findall(r"^(\w+):[ \t]+(\S+)", start, re.M))
    ready = re.findall(r"^ready-ms=(\d+)$", log.replace("\r", ""), re.M)
    assert fields.get("Status") == "ok" and fields.get("LaunchState", "COLD") == "COLD", fields
    assert fields.get("TotalTime", "").isdigit() and len(ready) == 1, (fields, ready)
    return int(fields["TotalTime"]), int(ready[0])


def app_nodes(nodes):
    return [node for node in nodes if node.get("package") == package]


def reveal_copy_action(find, shell, label, height_dp):
    """A report action can expose its label while still clipped by the scroll edge."""
    density = int(re.findall(r"density: (\d+)", shell("wm density"))[-1])
    minimum = int(height_dp * density / 160 + 0.5)

    def visible(nodes):
        bounds = touch_targets(nodes, density, (label,)).get(label)
        return bounds is not None and bounds[3] - bounds[1] >= minimum

    nodes = find(label, True, action=True, snapshot=True)
    if not visible(nodes):
        width, height = map(int, re.findall(r"(\d+)x(\d+)", shell("wm size"))[-1])
        shell("input swipe", width // 2, height * 3 // 4, width // 2, height // 2, 650)
        nodes = find(label, action=True, snapshot=True)
        assert visible(nodes), f"{label} must show its full {height_dp} dp target"
    return nodes


def wait_for_clipboard(shell, pause):
    """Wait for the Android 13+ clipboard preview to leave the next tap target."""
    if int(shell("getprop ro.build.version.sdk").strip()) < 33:
        return
    # UIAutomator still exposes the underlying app's buttons. Only inspect
    # current window titles, never the clipboard or historical focus records.
    clear = 0
    for _ in range(40):
        titles = re.findall(r"^\s*Window #\d+\s+Window\{([^}\n]+)\}", shell("dumpsys window windows"), re.M)
        if any(package in title for title in titles) and not any("clipboard" in title.lower() for title in titles):
            clear += 1
            if clear == 2:
                return
        else:
            clear = 0
        pause(0.3)
    raise AssertionError("The Android clipboard preview did not clear over the app")


def decline_microphone(nodes):
    """Only the negative action on DuctDelta's recording prompt."""
    controllers = {"com.android.packageinstaller", "com.google.android.packageinstaller",
                   "com.android.permissioncontroller", "com.google.android.permissioncontroller"}
    controls = [n for n in nodes if n.get("package") in controllers]
    labels = " ".join(n.get("text", "") for n in controls).lower()
    if "ductdelta" not in labels or ("record audio" not in labels and "microphone" not in labels):
        return None
    return next((n for n in controls if n.get("resource-id", "").endswith(":id/permission_deny_button")
                 and n.get("enabled") != "false"), None)


def wait_for_end(focused, send, expected):
    # Android reports UTF-16 offsets. EditorInfo can still show the original
    # tap position, so require a single unambiguous live selection.
    end = str(len(expected.encode("utf-16-le")) // 2)
    for _ in range(4):
        if not focused():
            raise AssertionError("Prefilled editor changed while moving the caret")
        state = send("dumpsys input_method")
        cursors = re.findall(r"\bmCursorSelStart=(-?\d+)\s+mCursorSelEnd=(-?\d+)\b", state)
        if set(cursors) == {(end, end)}:
            return
    raise AssertionError("The caret did not reach the end of the prefilled text")


def move_to_end(read, send, expected):
    """Wait for the original editor both before and after sending End once."""
    def focused():
        editor = read()
        return (editor.get("package") == package and editor.get("focused") == "true"
                and editor.get("text") == expected)

    for _ in range(4):
        if focused():
            send("input keyevent KEYCODE_MOVE_END")
            wait_for_end(focused, send, expected)
            return
    raise AssertionError("Expected the same prefilled editor to have focus")


def prepend_work_email(read, shell, address, prefix):
    """Finish one edit in the focused sign-in field before testing Home and End."""
    def focused(field):
        return field.get("package") == package and field.get("focused") == "true"

    editor = read()
    if not focused(editor) or editor.get("text") != address:
        raise AssertionError("Work email must still have focus and the original address")
    shell("input keyevent KEYCODE_MOVE_HOME")
    # Key dispatch can finish while the IME still has a caret at the end.
    # The address alone cannot distinguish Home from End. Check the live
    # selection, not the one captured when the keyboard first opened.
    for _ in range(4):
        editor = read()
        if not focused(editor) or editor.get("text") != address:
            raise AssertionError("Work email changed while moving the caret")
        cursors = re.findall(r"\bmCursorSelStart=(-?\d+)\s+mCursorSelEnd=(-?\d+)\b", shell("dumpsys input_method"))
        if set(cursors) == {("0", "0")}:
            break
    else:
        raise AssertionError("Work email caret did not reach the start of the address")
    shell("input text " + prefix)
    # A dump can land between key events. Permit only a growing prefix
    # before the complete original address. Never retype the prefix.
    previous = ""
    for _ in range(3):
        editor = read()
        text = editor.get("text", "")
        if not focused(editor) or not text.endswith(address):
            break
        entered = text.removesuffix(address)
        if entered == prefix:
            return
        if not prefix.startswith(entered) or not entered.startswith(previous):
            break
        previous = entered
    raise AssertionError(
        f"Work email edit failed (focused={focused(editor)}, length={len(text)}, "
        f"expected={len(prefix + address)}, original suffix={text.endswith(address)})"
    )


def append_report_cause(read, send, previous, suffix):
    """A visible keyboard can precede the selection change from the tap."""
    move_to_end(read, send, previous)
    send("input text %s" + suffix.replace(" ", "%s"))
    # A snapshot can arrive between key events. Only a prefix in the same
    # focused editor can still complete. Never send the suffix twice.
    expected = previous + " " + suffix
    for _ in range(3):
        editor = read()
        text = editor.get("text", "")
        if editor.get("package") != package or editor.get("focused") != "true":
            break
        if text == expected:
            return
        if not text.startswith(previous) or not expected.startswith(text):
            break
    raise AssertionError(
        f"Check the complete Confirmed cause before submitting the edit "
        f"(focused={editor.get('focused')}, length={len(text)}, expected={len(expected)})"
    )


def keyboard_target(read, action, value, height, density):
    """Wait for a form action above the keyboard with the intended editor focused."""
    # The IME can report itself visible while the footer is still at the
    # bottom of the phone. That old position can become the space bar.
    # These portrait emulators need more than 128 dp for the open keyboard.
    limit = height - round(128 * density / 160)
    minimum = round(48 * density / 160) - 1
    previous = None
    for _ in range(12):
        nodes = app_nodes(read())
        fields = [node for node in nodes if node.get("class") == "android.widget.EditText"
                  and node.get("focused") == "true"]
        if len(fields) != 1 or fields[0].get("text") != value:
            previous = None
            continue
        targets = []
        for node in nodes:
            if node.get("clickable") != "true" or node.get("enabled") != "true":
                continue
            if not any(action in (child.get("text"), child.get("content-desc"))
                       for child in node.iter("node") if child.get("package") == package):
                continue
            bounds = list(map(int, re.findall(r"-?\d+", node.get("bounds", ""))))
            if len(bounds) != 4:
                continue
            left, top, right, bottom = bounds
            if top >= 0 and bottom <= limit and min(right - left, bottom - top) >= minimum:
                targets.append((node, bounds))
        if len(targets) == 1 and targets[0][1] == previous:
            return targets[0][0]
        previous = targets[0][1] if len(targets) == 1 else None
    raise AssertionError(f"{action} must settle above the keyboard with the expected text")


def photo_retry_fits(nodes, density):
    """At 200% text a clipped label can still have a full 48 dp button."""
    nodes = app_nodes(nodes)
    buttons = touch_targets(nodes, density, ("Done", "Try again"))
    if len(buttons) != 2 or buttons["Done"][3] > buttons["Try again"][1]:
        return False
    for label, (left, top, right, bottom) in buttons.items():
        texts = [node for node in nodes if node.get("text") == label]
        if len(texts) != 1:
            return False
        coords = list(map(int, re.findall(r"-?\d+", texts[0].get("bounds", ""))))
        if len(coords) != 4:
            return False
        x, y, r, b = coords
        # Both labels exceed 24 dp at this size, including with nonlinear scaling.
        if not (left <= x < r <= right and top <= y < b <= bottom and b - y >= round(24 * density / 160)):
            return False
        if label == "Try again" and min(y - top, bottom - b) < round(12 * density / 160):
            return False
    return True


def saved_sync_button(nodes, status, saved, density):
    """The message and the time belong to one full-height Sync action."""
    for node in app_nodes(nodes):
        if node.get("clickable") != "true" or node.get("enabled") != "true":
            continue
        labels = {child.get("text") for child in node.iter("node")}
        if {status, saved} <= labels:
            left, top, right, bottom = map(int, re.findall(r"-?\d+", node.get("bounds")))
            assert right > left and bottom - top >= round(48 * density / 160)
            return node
    raise AssertionError("The status and saved time must share a Sync action")


def touch_targets(nodes, density, names):
    """Return visible, enabled actions with at least a 48 dp touch target."""
    minimum = round(48 * density / 160)
    buttons = {}
    for node in app_nodes(nodes):
        if node.get("clickable") != "true" or node.get("enabled") != "true":
            continue
        bounds = list(map(int, re.findall(r"-?\d+", node.get("bounds", ""))))
        if len(bounds) != 4 or min(bounds[2] - bounds[0], bounds[3] - bounds[1]) < minimum:
            continue
        for child in node.iter("node"):
            label = child.get("text")
            if label in names:
                buttons[label] = bounds
    return buttons


def issue_choices(nodes, density):
    """All three choices must fit at the bottom of the enlarged issue dialog."""
    names = ("Save for later", "Keep editing", "Discard changes")
    buttons = touch_targets(nodes, density, names)
    return len(buttons) == len(names) and all(
        buttons[a][3] <= buttons[b][1] for a, b in zip(names, names[1:])
    )


def day_rail(nodes, density, *, height=None):
    """Check the four actions, work list and pinned visit on a short display."""
    tabs = ("Day", "Library", "Profile", "New job")
    names = (*tabs, "Continue visit", "Choose job", "Open profile")
    heading = None
    sites = []
    buttons = {}
    regions = []
    for node in app_nodes(nodes):
        bounds = list(map(int, re.findall(r"-?\d+", node.get("bounds", ""))))
        if len(bounds) != 4:
            continue
        if node.get("scrollable") == "true":
            regions.append(bounds)
        if node.get("text") == "Your day":
            heading = bounds
        if node.get("text") == "Civic Center":
            sites.append(bounds)
        if node.get("enabled") != "true":
            continue
        for child in node.iter("node"):
            name = child.get("content-desc") or child.get("text")
            if name not in names:
                continue
            # Compose omits ACTION_CLICK on the currently selected tab.
            # Require the real selected state for Day and actions on the rest.
            if name == "Day":
                if node.get("selected") == "true":
                    buttons[name] = bounds
            elif node.get("clickable") == "true":
                buttons[name] = bounds
    if len(buttons) != len(names):
        return False
    minimum = round(48 * density / 160)
    for left, top, right, bottom in buttons.values():
        if top < 0 or (height is not None and bottom > height):
            return False
        if min(right - left, bottom - top) < minimum:
            return False
    # At the test's 200% type setting the title itself needs at least 48 dp.
    if heading is None or heading[3] - heading[1] < minimum:
        return False
    row = (heading, buttons["Choose job"], buttons["Open profile"])
    left, top, right, _ = buttons["Continue visit"]
    rail = [buttons[label] for label in tabs]
    if any(a[3] > b[1] for a, b in zip(rail, rail[1:])):
        return False
    edge = max(b[2] for b in rail)
    # The work card starts below the fold. Require a visible site in the
    # header, separate from the pinned action’s accessibility description.
    if not any(edge <= x and end - x >= 2 * minimum and 0 <= y < bottom <= heading[1]
               and bottom - y >= minimum / 2 for x, y, end, bottom in sites):
        return False
    # Two lines of a 16 sp warning at 200% type need about 77 dp.
    return any(edge <= x <= left < right <= end and y < bottom <= top
               and bottom - y >= round(80 * density / 160)
               and all(y <= box[1] < box[3] <= bottom for box in row)
               for x, y, end, bottom in regions)


def library_viewport(nodes):
    """Use the tallest scrollable region, excluding nested text editors."""
    regions = []
    for node in nodes:
        if node.get("scrollable") != "true" or node.get("class") == "android.widget.EditText":
            continue
        bounds = list(map(int, re.findall(r"-?\d+", node.get("bounds", ""))))
        if len(bounds) != 4:
            continue
        left, top, right, bottom = bounds
        if bottom > top and right > left:
            regions.append((bottom - top, top, (left + right) // 2))
    if not regions:
        return None
    height, top, x = max(regions)
    return x, top, top + height


def library_swipe(nodes):
    viewport = library_viewport(nodes)
    if viewport is None:
        return None
    x, top, bottom = viewport
    height = bottom - top
    return x, top + height * 74 // 100, top + height * 29 // 100, height


def saved_heading(nodes, title, number, compact):
    """Match the visible saved page under its heading, including enlarged type."""
    labels = {node.get("text"): node for node in nodes}
    header = labels.get(title)
    page = labels.get(f"PAGE {number} · TEXT SAVED")
    if header is None or page is None:
        return None
    left, top, right, bottom = map(int, re.findall(r"-?\d+", header.get("bounds")))
    page_top = int(re.findall(r"-?\d+", page.get("bounds"))[1])
    if bottom <= top or right <= left:
        return None
    assert page_top >= bottom, f"Page {number} should be below {title}"
    if compact:
        # 23 sp line height, 2 px per dp, at most 200% font scale, plus rounding.
        assert bottom - top <= 94, f"{title} wraps to multiple lines"
        if bottom - top < 46:
            return None
    return header


def restored_manual_row(nodes, title, number, compact):
    """The full heading and saved status must be inside the list after Back."""
    header = saved_heading(nodes, title, number, compact)
    if header is None:
        return False
    status = next(n for n in nodes if n.get("text") == f"PAGE {number} · TEXT SAVED")
    top = int(re.findall(r"-?\d+", header.get("bounds"))[1])
    left, start, right, bottom = map(int, re.findall(r"-?\d+", status.get("bounds")))
    if right <= left or bottom <= start:
        return False
    viewport = library_viewport(nodes)
    if viewport is None:
        # A short list can fit without a scrollable region on a larger phone.
        return not compact
    # UI Automator clips bounds at the list edges but still returns all the text.
    _, first, last = viewport
    return first < top and bottom < last
