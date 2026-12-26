"""Check draft photos through Android's system picker on an empty CI emulator."""
import re
import subprocess
import time
from xml.etree.ElementTree import ParseError

NAMES = {"DD-A.jpg", "DD-B.jpg"}
PACKAGES = {"com.android.providers.media.module", "com.google.android.providers.media.module",
            "com.android.providers.media"}


def verify_album(output):
    names = re.findall(r"_display_name=([^\r\n]+)", output)
    if not set(names) <= NAMES or len(names) > len(NAMES):
        raise AssertionError("The photo test only runs in an isolated album")
    return set(names) == NAMES


def box(value):
    return list(map(int, re.findall(r"-?\d+", value)))


def thumbnails(tree):
    items = {}
    for node in tree.iter("node"):
        if node.get("package") not in PACKAGES:
            continue
        resource = node.get("resource-id","").split("/")[-1]
        description = node.get("content-desc","").lower()
        if resource not in ("icon_thumbnail","thumbnail") and not description.startswith("photo taken"):
            continue
        bounds = box(node.get("bounds",""))
        if len(bounds) == 4:
            left,top,right,bottom = bounds
            if min(right-left,bottom-top) >= 64:
                items[top,left] = node
    return [items[key] for key in sorted(items)]


def within_view(image, remove, submit):
    # The test sets a 320 x 568 dp display with two pixels per dp.
    # Accessibility clips the bounds of descendants at the scroll edges.
    _,top,_,bottom = box(image)
    _,first,_,last = box(remove)
    _,footer,_,_ = box(submit)
    return top >= 112 and bottom - top >= 296 and first >= bottom and last - first >= 104 and last + 8 <= footer


def album(adb, shell):
    from fixture import photos
    assert shell("getprop ro.kernel.qemu").strip() == "1", "A disposable emulator is required"

    def images():
        return shell("content query --uri content://media/external/images/media --projection _display_name")

    assert "No result" in images(), "Use a fresh CI emulator with an empty media library"
    shell("mkdir -p /sdcard/Pictures")
    for name,asset in (("DD-A.jpg","panel-test.jpg"),("DD-B.jpg","condenser-rows.jpg")):
        path = "/sdcard/Pictures/" + name
        adb("push",photos / asset,path)
        shell("am broadcast -a android.intent.action.MEDIA_SCANNER_SCAN_FILE -d file://" + path)
    for _ in range(20):
        if verify_album(images()):
            return
        time.sleep(1)
    raise AssertionError("The two test photos did not appear in MediaStore")


def pick(index, screen, tap_node, shot):
    for _ in range(16):
        try:
            tree = screen()
        except (ParseError,subprocess.CalledProcessError):
            continue
        rows = thumbnails(tree)
        if len(rows) == 2:
            tap_node(rows[index])
            return
        time.sleep(0.4)
    shot("failed-picker")
    raise AssertionError("Missing the two system photo picker thumbnails")


def verify_preview(screen,label):
    tree = screen()
    parents = {child: parent for parent in tree.iter() for child in parent}

    def target(text):
        for node in tree.iter("node"):
            if text not in (node.get("content-desc"),node.get("text")):
                continue
            while node is not None and node.get("clickable") != "true":
                node = parents.get(node)
            if node is not None:
                return node.get("bounds")
        raise AssertionError("Missing action " + text)

    photo,remove,submit = [target(key) for key in label]
    assert within_view(photo,remove,submit), (photo,remove,submit)
