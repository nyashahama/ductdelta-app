"""Exercise a real emulator transport change with a loopback-only HTTPS endpoint."""
from pathlib import Path
import os
import re
import subprocess
import threading

from batch_fixture import HandoffLab

assert os.getenv("GITHUB_ACTIONS") == "true"
assert re.fullmatch("emulator-[0-9]+", subprocess.check_output(["adb","get-serialno"]).decode().strip())
prior = Path(__file__).with_name("note_recovery.py").read_text()
setup = prior[:prior.index("def run():")]
tunnel = 'adb("reverse", "tcp:8787", "tcp:8787")'
assert setup.count(tunnel) == 1
exec(compile(setup.replace(tunnel, ""), "note_recovery.py", "exec"))
assert "1" in {shell("getprop "+k).strip() for k in ("ro.kernel.qemu", "ro.boot.qemu")}
assert "8787" not in adb("reverse","--list").decode()
shell("svc power stayon true")
print("Transport check",system,flush=True)


def describe(route, system_info):
    link = re.search(r"\bdev ([A-Za-z0-9_.-]+)", route)
    interface = link[1] if link else ""
    active = re.search(r"Active default network:\s*(\S+)", system_info, re.I)
    key = active[1] if active else "unknown"
    lines = [line for line in system_info.splitlines()
             if "NetworkAgentInfo" in line and key.isdigit()
             and re.search(r"\b"+key+r"\b",line)]
    def transports(line):
        found = re.search(r"Transports:\s*(.*?)\s+Capabilities:", line)
        return set(re.findall("[A-Z_]+",found[1])) if found else set()
    tags = sorted(set().union(*(transports(line) for line in lines)))
    if not interface and key.lower() in {"none", "null", "-1"}:
        mode = "none"
    elif interface and tags == ["WIFI"]:
        mode = "wifi"
    elif interface and tags == ["CELLULAR"]:
        mode = "cell"
    else:
        mode = "other"
    return dict(mode=mode, device=interface, network=key, transports=tags,
                validated=any("VALIDATED" in line for line in lines))


def connection():
    route = shell("ip route get 10.0.2.2 2>/dev/null || true")
    return describe(route, shell("dumpsys connectivity"))


def wait_route(target):
    previous = None
    for _ in range(50):
        row = connection()
        if row != previous:
            print("Route",target,row)
            previous = row
        if row["mode"] == target:
            return row
        time.sleep(1)
    raise AssertionError((target,previous))


def airplane(on):
    shell("cmd connectivity airplane-mode", "enable" if on else "disable")
    if on:
        shell("svc wifi disable")
    for _ in range(15):
        if shell("settings get global airplane_mode_on").strip() == str(int(on)):
            return
        time.sleep(1)
    raise AssertionError("Airplane mode did not change")


def reconnect(target):
    # Allow only one radio so a delayed Wi-Fi association cannot race mobile.
    shell("svc data", "disable" if target=="wifi" else "enable")
    shell("svc wifi disable")
    start_at = time.monotonic()
    airplane(False)
    if target == "wifi":
        shell("svc wifi enable")
    return start_at, wait_route(target)


def save(text):
    tap("Note")
    find("Close note")
    wait_keyboard(True)
    shell("input text",text)
    visible = find("Save note",action=True,snapshot=True)
    field, = [n for n in visible if n.get("class") == "android.widget.EditText"]
    assert field.get("text") == text
    tap_node(next(n for n in visible if "Save note" in (n.get("text"), n.get("content-desc"))))


def names(tree):
    nodes = app_nodes(tree.iter("node"))
    return [label for n in nodes for label in (n.get("text"), n.get("content-desc")) if label]


def capture(tag):
    xml = screen()
    (out/(tag+".xml")).write_bytes(ET.tostring(xml))
    shot(tag)
    return names(xml)


def confirm(lab, text):
    for _ in range(180):
        with lab.lock:
            assert not lab.failures,lab.failures
            matches = [a for a in lab.attempts if a["text"]==text and not a["held"]]
        if matches:
            return matches[0]
        time.sleep(.5)
    raise AssertionError(("No receipt", text))


def handoff(lab, pid, n, before, after, inflight):
    original = wait_route(before)
    text = lab.expected[n]
    lab.hold = text if inflight else None
    lab.drop.clear()
    lab.waiting.clear()
    assert len(lab.attempts) >= n
    if inflight:
        save(text)
        assert lab.waiting.wait(18)
    airplane(True)
    try:
        wait_route("none")
        assert shell("settings get global airplane_mode_on").strip()=="1"
        offline = time.monotonic()
    finally:
        lab.drop.set()
    if not inflight:
        save(text)
    banner = "Offline · 1 waiting"
    find(banner, attempts=35)
    tag = str(n)+"-"+before
    assert banner in capture(tag+"-offline")
    polls = 0
    while True:
        assert connection()["mode"] == "none"
        assert not any(a["text"]==text and not a["held"] for a in lab.attempts)
        polls += 1
        if time.monotonic()-offline >= 60:
            break
        time.sleep(4)
    verify_process(pid)
    downtime = time.monotonic()-offline
    started, restored = reconnect(after)
    receipt = confirm(lab, text)
    assert receipt["when"]>=started
    sent = receipt["when"]-started
    find("Diagnosis")
    for _ in range(24):
        labels = names(screen())
        if "Diagnosis" in labels and not any("waiting" in t.lower() or t.startswith("Offline") for t in labels):
            break
        time.sleep(.4)
    else:
        raise AssertionError(("Still waiting",labels[:24]))
    active = wait_route(after)
    assert active["network"]!=original["network"] or active["device"]!=original["device"]
    capture(tag+"-confirmed")
    with lab.lock:
        accepted = lab.log[lab.initial_size:]
        assert len(accepted)==n+1==len(lab.batch)==len(lab.active_keys)
        assert [x["payload"]["text"] for x in accepted]==lab.expected[:n+1]
        transfers = [a for a in lab.attempts if a["text"]==text]
        assert transfers[0]["held"] == inflight and not receipt["held"]
        assert receipt["replayed"] == inflight
        if inflight:
            assert transfers[0]["socket"]!=receipt["socket"]
    verify_process(pid)
    row = dict(before=original,after=active,interrupted=inflight,seconds_offline=round(downtime,2),
               polls=polls,accepted_after=round(sent,3),receipts=len(accepted),requests=transfers)
    lab.history.append(row)
    print("Handoff", row, flush=True)
    (out/"handoffs.json").write_text(json.dumps(dict(api=system,reused=lab.reused,rows=lab.history)))


def trial(lab):
    reconnect("wifi")
    start()
    find("Send code")
    type_field("alex@example.test")
    tap("Send code", True)
    find("Verify & sign in", True)
    tap("android.widget.EditText", True)
    shell("input text","123456")
    find("Your day")
    tap("Continue visit", True)
    find("Diagnosis")
    pid = shell("pidof",package).strip()
    save(lab.expected[0])
    confirm(lab,lab.expected[0])
    find("Diagnosis")
    print("Baseline",len(lab.attempts),lab.reused)
    for i,(src,dst,held) in enumerate([
        ("wifi","cell",False), ("cell","wifi",True),
        ("wifi","cell",True), ("cell","wifi",False)
    ], 1):
        handoff(lab,pid,i,src,dst,held)
    tap("Back")
    find("Your day")
    tap("Profile")
    tap("SYNC",True)
    find("All changes sent")
    capture("05-sent")
    assert not lab.failures and len(lab.batch)==5
    assert sum(a["held"] for a in lab.attempts)==2
    assert lab.reused>0
    verify_process(pid)
    print("Verified both directions with queued and interrupted notes",system)


identity=Path(os.environ["RUNNER_TEMP"])/"handoff"
with HandoffLab(identity) as server:
    threading.Thread(target=server.serve_forever,daemon=True).start()
    try:
        trial(server)
    except Exception:
        print("Failure state",server.failures,len(server.attempts),connection())
        print("Labels",capture("handoff-failed")[:18])
        raise
    finally:
        server.drop.set()
        server.shutdown()
