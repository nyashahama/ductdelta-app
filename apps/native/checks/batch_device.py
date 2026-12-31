"""Accumulate and replay 20 notes from a fresh preview on an ephemeral emulator."""
from pathlib import Path
import os
import threading

from batch_fixture import QueueLab

assert os.getenv("GITHUB_ACTIONS") == "true"
prior = Path(__file__).with_name("note_recovery.py").read_text()
exec(compile(prior[:prior.index("def run():")], "note_recovery.py", "exec"))
assert re.fullmatch("emulator-[0-9]+", adb("get-serialno").decode().strip())
assert "1" in {shell("getprop " + k).strip() for k in ("ro.kernel.qemu", "ro.boot.qemu")}
assert shell("wm density").strip().endswith("320")


def capture(name):
    shot(name)
    tree = screen()
    ET.ElementTree(tree).write(out / (name + ".xml"), encoding="utf-8")
    return list(tree.iter("node"))


def boot_id():
    value = shell("cat /proc/sys/kernel/random/boot_id 2>/dev/null || true").strip()
    if re.fullmatch("[a-f0-9-]{36}", value):
        return value
    return shell("settings get global boot_count").strip()


def reboot_trial():
    before = boot_id()
    assert before and before != "null"
    verify_process(shell("pidof",package).strip())
    shell("am force-stop", package)
    assert not shell("pidof " + package + " || true").strip()
    adb("reboot")
    time.sleep(5)
    subprocess.run(["adb","wait-for-device"], timeout=220, check=True)
    for _ in range(240):
        try:
            if shell("getprop sys.boot_completed").strip() == "1" and boot_id() != before:
                break
        except subprocess.CalledProcessError:
            pass
        time.sleep(1)
    else:
        raise AssertionError("Emulator did not complete a new boot")
    adb("reverse","tcp:8787","tcp:8787")
    shell("input keyevent KEYCODE_WAKEUP")
    shell("wm dismiss-keyguard")
    # Android 11 discards the WindowManager override at reboot.
    print("After boot", shell("wm size").strip(), shell("wm density").strip())
    shell("wm size 720x1280")
    shell("wm density 320")
    shell("settings put secure show_ime_with_hard_keyboard 1")
    time.sleep(5)
    assert shell("wm density").strip().endswith("320")
    assert shell("wm size").strip().endswith("720x1280")
    print("Verified reboot", system, flush=True)


def open_after_boot(tag):
    # The system can recreate the first Activity during boot. Record
    # every draw for this launch. The ordinary cold starts before and
    # after this round still require a single unambiguous ready time.
    shell("am force-stop", package)
    started = shell("am start -W -n", activity)
    assert "Status: ok" in started and "LaunchState: COLD" in started, started
    find("Your day")
    find("Civic Center", action=True)
    pid = shell("pidof", package).strip()
    assert pid.isdigit()
    raw = shell("logcat", "-d", "-b", "main", "-v", "raw", "--pid=" + pid, "-s", "DuctDeltaStart:I")
    clocks = [int(s.strip().split("=")[1])for s in raw.splitlines()if s.startswith("ready-ms=")]
    assert clocks and min(clocks)>0
    print(tag, "first app launch after reboot", clocks)
    (out / (tag+"-after-boot.txt")).write_text(started + raw)


def enter(text, index):
    tap("Note")
    find("Close note")
    wait_keyboard(True)
    shell("input text",text)
    save = find("Save note",action=True,snapshot=True)
    field, = [n for n in save if n.get("class") == "android.widget.EditText"]
    assert field.get("text") == text, field.attrib
    tap_node(next(n for n in save if "Save note" in (n.get("text"), n.get("content-desc"))))
    banner = "Offline · " + str(index) + " waiting"
    find(banner)
    print("Queued", index, text, banner, flush=True)


def round_trip(lab, tag, lose):
    terms = [tag + str(i).zfill(2) for i in range(1,21)]
    cold_day(tag+"-online")
    tap("Continue visit", True)
    find("Diagnosis")
    pid = shell("pidof", package).strip()
    lab.begin(terms, lose)
    for index, text in enumerate(terms,1):
        enter(text,index)
        assert len(lab.log) == lab.start_count
        verify_process(pid)
        if index in (1,20):
            capture(tag+f"-queued-{index:02}")
    reboot_trial()
    assert lab.offline
    open_after_boot(tag)
    banner = "Offline · 20 waiting"
    find(banner)
    capture(tag+"-restored")
    tap("Profile")
    find("SYNC",True,True)
    find(banner)
    capture(tag+"-profile")
    tap("SYNC",True)
    find("20 waiting")
    find("Sync now",action=True)
    find(terms[0])
    capture(tag+"-review")
    assert len(lab.log)==lab.start_count and lab.offline_poll.wait(timeout=15)
    pid = shell("pidof", package).strip()
    sync = find("Sync now",action=True)
    released = lab.reconnect()
    tap_node(sync)
    shown = find("All changes sent", snapshot=True, attempts=42)
    complete = time.monotonic()
    record = lab.verify()
    record.update(confirmed=round(complete-released,3), rebooted=True)
    print("Result",system,tag,record,flush=True)
    (out/"queue.json").write_text(json.dumps(dict(api=system, rows=lab.history),indent=2))
    assert not any("waiting" in n.get("text","").lower() for n in shown)
    capture(tag+"-sent")
    verify_process(pid)
    cold_day(tag+"-confirmed")
    check=find("Your day",snapshot=True)
    assert not any("waiting" in n.get("text","").lower() for n in check)
    assert len(lab.log)==lab.start_count+20 and not lab.failures
    return record


def trial(lab):
    start()
    find("Send code")
    type_field("alex@example.test")
    tap("Send code", True)
    find("Verify & sign in", True)
    tap("android.widget.EditText", True)
    shell("input text","123456")
    find("Your day")
    find("Continue visit",True,True)
    records = [round_trip(lab,"Normal",False),round_trip(lab,"Resent",True)]
    assert all(r["accepted"] <= 10 for r in records), records
    print("40 notes persisted across two reboots and sent in order", system, flush=True)


with QueueLab(8787) as server:
    threading.Thread(target=server.serve_forever,daemon=True).start()
    try:
        trial(server)
    except Exception:
        print("Lab state",server.offline,server.failures,len(server.log)-server.initial_size,getattr(server,"attempts",None))
        try:
            nodes=capture("batch-failed")
            print("Final labels",[n.get("text") for n in app_nodes(nodes) if n.get("text")][:27])
        except Exception as exc:
            print("Could not capture the interrupted test",repr(exc))
        raise
    finally:
        server.shutdown()
