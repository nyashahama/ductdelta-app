"""Exercise Android's system date controls on the compact preview."""

import re


def check_date_controls(nodes, density):
    fields = [n for n in nodes if n.get("resource-id") == "android:id/numberpicker_input"]
    buttons = [n for n in nodes if n.get("resource-id") in ("android:id/button1", "android:id/button2")]
    assert len(fields) == 3 and all(n.get("text") for n in fields), "Missing part of the selected date"
    assert len(buttons) == 2
    minimum = round(48 * density / 160) - 1
    for node in fields + buttons:
        assert node.get("enabled") == "true" and node.get("clickable") == "true"
        left, top, right, bottom = map(int, re.findall(r"-?\d+", node.get("bounds")))
        assert min(right - left, bottom - top) >= minimum, node.attrib


def turn_calendar(shell, find):
    # Even when OK and Cancel fit, a calendar can hide the selected week
    # below the window. Turn the open picker without changing screen density.
    density = int(re.findall(r"density: (\d+)", shell("wm density"))[-1])
    width, height = (round(dp * density / 160) for dp in (568, 320))
    original = shell("settings get system font_scale").strip()
    try:
        shell("wm size", f"{width}x{height}")
        shell("settings put system font_scale 2.0")
        controls = find("android:id/numberpicker_input", snapshot=True)
        check_date_controls(controls, density)
    finally:
        if original == "null":
            shell("settings delete system font_scale")
        else:
            shell("settings put system font_scale", original)
        shell("wm size reset")
    find("android:id/date_picker_header_date")
    find("android:id/button1", action=True)
