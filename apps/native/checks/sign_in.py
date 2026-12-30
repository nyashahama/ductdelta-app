"""Exercise Gboard Done on a fresh 16 KB emulator, with synthetic addresses."""
import os
import threading
from http.server import ThreadingHTTPServer
from pathlib import Path
from fixture import Handler

assert os.environ.get("GITHUB_ACTIONS") == "true"
source = Path(__file__).with_name("android.py").read_text()
exec(compile(source[:source.rindex('adb("reverse","tcp:8787"')], "android.py", "exec"))
assert "1" in {shell("getprop " + prop).strip() for prop in ("ro.kernel.qemu", "ro.boot.qemu")}
assert int(shell("getprop ro.build.version.sdk")) == 36
assert "1080x2280" in shell("wm size")
assert "com.google.android.inputmethod.latin" in shell("settings get secure default_input_method")
expected = []
received = []


def record(path, body):
    received.append((path.rsplit("/", 1)[1], body.get("email"), body.get("code")))


def exercise():
    adb("reverse", "tcp:8787", "tcp:8787")
    shell("input keyevent KEYCODE_WAKEUP")
    shell("wm dismiss-keyguard")
    shell("settings put secure show_ime_with_hard_keyboard 1")
    shell("pm clear", package)
    shell("am start -W -n", package + "/com.ductdelta.mobile.MainActivity")
    find("Send code")
    field = "android.widget.EditText"
    address = ""
    for turn, suffix in enumerate(("alex@example.te", "s", "t"), 1):
        active = find(field, action=True)
        if address:
            assert active.get("text") == address
        tap_node(active)
        wait_keyboard(True)
        if address:
            move_to_end(lambda: find(field, action=True), shell, address)
        if turn == 1:
            shot("01-work-keyboard")
        address += suffix
        expected.append(("start", address, None))
        # The bottom-right Done key on the stock 1080 x 2280 Pixel 4 keyboard.
        # Use a single shell call, with no intervening accessibility wait.
        shell("input text " + suffix + "; input tap 990 2075")
        find("Verify & sign in", True)
        find(address)
        assert received == expected, turn
        assert find(field, action=True).get("text") in ("", "6 digits")
        shot(f"0{turn+1}-fresh")
        print("Done kept final character and requested once", turn)
        tap(field)
        wait_keyboard(True)
        if turn < 3:
            shell("input text 12")
            assert find(field, action=True).get("text") in ("12", "••")
            tap("Change email", True)
            find("Send code", True)
    assert address == "alex@example.test"
    expected.append(("verify", address, "654321"))
    shell("input text 654321")
    messages = {"Enter the newest code sent to the address above.", "Try the latest code."}
    for _ in range(10):
        if any(n.get("text") in messages for n in app_nodes(list(screen().iter("node")))):
            break
        time.sleep(0.35)
    else:
        raise AssertionError("No rejection on screen")
    assert received == expected
    assert find(field, action=True).get("focused") == "true"
    shot("05-retry")
    expected.append(("verify", address, "123456"))
    shell("input text 123456")
    find("Your day")
    find("Civic Center")
    shot("06-signed-in")
    assert received == expected
    print("Three distinct sends, one rejection and one successful check. No duplicate requests.")


with ThreadingHTTPServer(("127.0.0.1", 8787), Handler) as host:
    host.check_entry = True
    host.accept_entry = record
    threading.Thread(target=host.serve_forever, daemon=True).start()
    try:
        exercise()
    except Exception:
        shot("failed")
        print("Sent and expected request counts", len(received), len(expected), "exact match", expected == received)
        raise
    finally:
        host.shutdown()
