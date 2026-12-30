"""Drive the mobile web build through a technician's field day in Chromium.

Run by TestMobileFieldFlow (cmd/server/mobile_e2e_test.go), which passes the
front origin as the argument and the synthetic fixture on stdin. Set
MOBILE_E2E_SHOTS to a directory to keep a screenshot of every step, and
AXE_CORE_JS to check each screen with axe-core.
"""
import base64
import json
import os
import re
import shutil
import sys
import tempfile
import textwrap
import time
import urllib.error
import urllib.parse
import urllib.request
import wave
from io import BytesIO

from PIL import Image, ImageDraw, ImageFont
from playwright.sync_api import expect, sync_playwright

base = sys.argv[1]
day = json.load(sys.stdin)
shots = os.environ.get("MOBILE_E2E_SHOTS")
if shots:
    os.makedirs(shots, exist_ok=True)
axe = os.environ.get("AXE_CORE_JS")
issues = []
errors = []
WAIT = 30_000


def font(size, bold=False):
    names = ["DejaVuSans-Bold.ttf", "LiberationSans-Bold.ttf"] if bold else ["DejaVuSans.ttf", "LiberationSans-Regular.ttf"]
    for name in names:
        for folder in ("/usr/share/fonts/truetype/dejavu", "/usr/share/fonts/truetype/liberation", ""):
            try:
                return ImageFont.truetype(os.path.join(folder, name) if folder else name, size)
            except OSError:
                continue
    return ImageFont.load_default(size)


def render_page(page):
    """A synthetic manual page: title, wrapped text, warnings and a diagram."""
    image = Image.new("RGB", (1275, 1650), "white")
    draw = ImageDraw.Draw(image)
    draw.rectangle((0, 0, 1275, 110), fill="#1f2937")
    draw.text((70, 34), f"{day['document_title']}  ·  Page {page['number']}", font=font(36, True), fill="white")
    draw.text((70, 170), page["title"], font=font(54, True), fill="#111827")
    y = 270
    for warning in page["warnings"]:
        draw.rectangle((70, y, 1205, y + 120), outline="#b45309", width=5, fill="#fef3c7")
        draw.text((100, y + 22), "WARNING", font=font(30, True), fill="#78350f")
        draw.text((100, y + 66), warning[:70], font=font(26), fill="#78350f")
        y += 160
    for line in textwrap.wrap(page["text"], 52):
        draw.text((70, y), line, font=font(34), fill="#1f2937")
        y += 52
    if page["kind"] == "wiring":
        top = y + 60
        for i, label in enumerate(["CONTACTOR", "CAPACITOR", "FAN MOTOR"]):
            x = 90 + i * 390
            draw.rectangle((x, top, x + 300, top + 160), outline="#111827", width=6)
            draw.text((x + 30, top + 60), label, font=font(30, True), fill="#111827")
            if i:
                draw.line((x - 90, top + 80, x, top + 80), fill="#111827", width=6)
    draw.text((70, 1570), "Synthetic test manual. Not for field use.", font=font(24), fill="#6b7280")
    return image


def nameplate_video(path):
    """A still nameplate as a Y4M file for Chromium's fake camera."""
    width, height = 1280, 720
    image = Image.new("RGB", (width, height), "#2b3138")
    draw = ImageDraw.Draw(image)
    draw.rounded_rectangle((250, 110, 1030, 610), radius=28, fill="#c9ced4", outline="#8a9099", width=8)
    for x, y in ((285, 145), (995, 145), (285, 575), (995, 575)):
        draw.ellipse((x - 14, y - 14, x + 14, y + 14), fill="#80868f")
    draw.text((320, 160), "AURORA COMFORT", font=font(58, True), fill="#1b1f24")
    rows = [("MODEL", "AR-48TC"), ("SERIAL", "AC2304418"), ("REFRIGERANT", "R-454B  7.2 LB"), ("VOLTS / PH / HZ", "208-230 / 1 / 60"), ("MCA / MOCP", "18.4 A / 25 A")]
    for i, (label, value) in enumerate(rows):
        draw.text((320, 260 + i * 66), label, font=font(30, True), fill="#3b4148")
        draw.text((660, 256 + i * 66), value, font=font(36, True), fill="#111418")
    ycc = image.convert("YCbCr")
    y_plane, cb, cr = ycc.split()
    half = (width // 2, height // 2)
    frame = y_plane.tobytes() + cb.resize(half).tobytes() + cr.resize(half).tobytes()
    with open(path, "wb") as out:
        out.write(f"YUV4MPEG2 W{width} H{height} F10:1 Ip A1:1 C420jpeg\n".encode())
        for _ in range(10):
            out.write(b"FRAME\n" + frame)


def put_object(key, data, content_type):
    request = urllib.request.Request(f"{base}/fixture/{key}", data=data, method="PUT", headers={"Content-Type": content_type})
    with urllib.request.urlopen(request, timeout=10) as reply:
        assert reply.status == 200, key


def expire_uploaded_photo(page, key):
    url = f"{base}/fixture/{key}"
    assert page.request.head(url).status == 200, "missing photo before expiry"
    expired = page.request.post(base + "/__e2e/expire-photo", params={"key": key})
    assert expired.status == 204, expired.status
    assert page.request.head(url).status == 404, "expired photo bytes are still available"


def api(method, path, token, body=None, headers=None):
    request = urllib.request.Request(
        base + path,
        data=None if body is None else json.dumps(body).encode(),
        method=method,
        headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json", "X-App-Version": "1.0.0", **(headers or {})},
    )
    # Fixture setup and second-device requests share the phone's allowance.
    # The identity limiter refuses these before dispatch. Retry only its
    # explicit one-second response, never a lost reply or a sign-in attempt.
    deadline = time.monotonic() + 5
    while True:
        try:
            with urllib.request.urlopen(request, timeout=10) as reply:
                return reply.headers, json.loads(reply.read() or b"null")
        except urllib.error.HTTPError as error:
            if (not token or error.code != 429 or error.headers.get("Retry-After") != "1"
                    or time.monotonic() + 1 > deadline):
                raise
            error.close()
            time.sleep(1)


def check_delayed_speech(page, context, session_id):
    step("find a typed alternative when speech is unavailable")
    page.get_by_test_id("enter-reading").click()
    for key in "2.1":
        page.get_by_test_id(f"key-{key}").click()
    page.get_by_test_id("record-reading").click()
    expect(page.get_by_test_id("step-title")).to_contain_text("spin freely", timeout=WAIT)

    # The fixture has no speech provider. Submit one second of silence as a
    # second client would. Its audio remains saved even after the 503.
    token = page.evaluate("localStorage.getItem('dd.token')")
    path = f"/v1/sessions/{session_id}"
    _, session = api("GET", path, token)
    card = next(e for e in reversed(session["events"]) if e["kind"] == "step_card")
    clip = BytesIO()
    with wave.open(clip, "wb") as audio:
        audio.setnchannels(1)
        audio.setsampwidth(2)
        audio.setframerate(16000)
        audio.writeframes(bytes(32000))
    data = clip.getvalue()
    _, slot = api("POST", "/v1/uploads", token, {"kind": "audio", "content_type": "audio/wav", "bytes": len(data)})
    put_object(slot["key"], data, "audio/wav")
    # The other client should write while this phone shows Offline, even
    # if the page takes a moment to process the change of connection.
    connection = page.get_by_test_id("visit-connection")
    job_url = f"{base}/v1/jobs/{session['job_id']}"
    interrupted = []
    throttled = False

    def reconnect_job(route):
        nonlocal throttled
        # Keep the handler installed while the first request is pending.
        # Replacing it can release that request before the second reconnect.
        if not interrupted:
            interrupted.append(route)
        elif not throttled:
            throttled = True
            route.fulfill(status=429, headers={"Retry-After": "1"}, json={"code": "rate_limited"})
        else:
            route.continue_()

    context.set_offline(True)
    try:
        expect(connection).to_contain_text("Offline", timeout=WAIT)
        # The first reconnect gets the saved recording, but the job
        # refresh is still in flight when the phone loses signal again.
        page.route(job_url, reconnect_job)
        api("POST", path + "/events", token, {
            "id": "01999724-7596-7707-8a20-fd53f31d5792", "kind": "audio",
            "payload": {"v": 1, "for_card_seq": card["seq"], "key": slot["key"], "duration_ms": 1000},
        })
        raise AssertionError("Expected the missing speech provider to offer typed input")
    except urllib.error.HTTPError as error:
        assert error.code == 503 and "typed_input" in json.loads(error.read())["degraded_features"]
    finally:
        context.set_offline(False)
    fallback = page.get_by_test_id("type-answer")
    expect(fallback).to_be_visible(timeout=WAIT)
    fallback.scroll_into_view_if_needed()
    expect(page.get_by_text("Voice answer saved", exact=True)).to_be_visible()
    expect(page.get_by_test_id("choice-Spins freely")).to_be_visible()
    expect(connection).to_contain_text("Saved visit", timeout=WAIT)
    assert len(interrupted) == 1
    shot(page, "07aa-voice")
    audit(page, "typed response to delayed speech")

    step("keep unsent text as a note after another phone answers")
    fallback.click()
    text = "Turns freely but makes a clicking sound"
    field = page.get_by_test_id("text-answer-input")
    expect(field).to_be_visible()
    replies = []

    def job_refreshed(response):
        if response.url != job_url or response.request.method != "GET":
            return False
        replies.append((response.status, response.headers.get("retry-after")))
        # Only a one-second refusal is retryable here. The client owns both
        # retry attempts and the original deadline still bounds the whole read.
        return replies[-1] != (429, "1") or len(replies) == 3

    context.set_offline(True)
    try:
        expect(connection).to_contain_text("Offline", timeout=WAIT)
        field.fill(text)
        api("POST", path + "/events", token, {
            "id": "01999724-7596-7707-8a20-fd53f31d5793", "kind": "answer",
            "payload": {"v": 1, "for_card_seq": card["seq"], "choice": "Could not check"},
        })
    finally:
        with page.expect_response(job_refreshed, timeout=WAIT) as refreshed:
            context.set_offline(False)
    assert replies[0] == (429, "1") and refreshed.value.status == 200, replies
    assert refreshed.value.json()["session"]["id"] == session_id
    interrupted[0].abort("internetdisconnected")
    page.unroute(job_url, reconnect_job)
    review = page.get_by_test_id("previous-answer")
    expect(review).to_contain_text(text, timeout=WAIT)
    expect(review).to_contain_text("Could not check")
    expect(page.get_by_test_id("text-answer-submit")).to_have_count(0)
    expect(connection).to_contain_text("Online", timeout=WAIT)
    shot(page, "07ab-changed-answer")
    audit(page, "unsent typed answer")
    review.get_by_role("button", name="Save as note", exact=True).click()
    expect(review).to_have_count(0, timeout=WAIT)
    expect(page.get_by_test_id("step-title")).to_have_text("What prevented the fan check?", timeout=WAIT)
    return text


def check_long_answer(page, context):
    step("keep a long typed answer in the log and the next action on screen")
    # A scanned identifier can be longer than the phone is wide. The root
    # page still fits even if the visit itself scrolls sideways.
    answer = "Waiting for a call. Asset tag ".ljust(4000, "W")
    page.get_by_test_id("session-menu").click()
    page.get_by_test_id("menu-type").click()
    page.get_by_test_id("text-answer-input").fill(answer)
    context.set_offline(True)
    page.get_by_test_id("text-answer-submit").click()
    saved = page.get_by_test_id("queued-answer").get_by_role("button", name=re.compile("^You recorded: Waiting for"))
    expect(saved).to_be_visible(timeout=WAIT)
    assert saved.evaluate("el => el.scrollWidth <= el.clientWidth + 1 && el.offsetHeight < 200")
    saved.click()
    expect(page.get_by_test_id("step-history")).to_contain_text(answer)
    close = page.get_by_role("button", name="Close sheet", exact=True)
    close.click()
    context.set_offline(False)
    correct = page.get_by_test_id("correct-last")
    expect(correct).to_be_visible(timeout=WAIT)
    correct.scroll_into_view_if_needed()
    assert correct.evaluate("""el => {
        const row = el.parentElement
        return row.scrollWidth <= row.clientWidth + 1 && row.offsetHeight < 200 &&
          row.getBoundingClientRect().left >= 0 && el.getBoundingClientRect().right <= innerWidth + 1
    }"""), "the previous answer shifted the next check off the phone"
    expect(page.get_by_test_id("step-title")).to_have_text("Stop and review this check", timeout=WAIT)
    expect(page.get_by_test_id("choice-Contact lead")).to_have_count(0)
    expect(page.get_by_test_id("ask-lead")).to_be_visible()
    page.get_by_test_id("session-menu").click()
    expect(page.get_by_test_id("menu-type")).to_have_count(0)
    page.get_by_test_id("menu-feedback").click()
    expect(page.get_by_test_id("feedback")).to_be_visible()
    expect(page.get_by_role("switch")).to_have_count(0)
    close.click()
    shot(page, "07ac-long-answer")
    correct.click()
    expect(page.get_by_label("Corrected answer", exact=True)).to_have_value(answer)
    close.click()
    return answer


def change_reading_on_second_phone(page, context, job_id):
    token = page.evaluate("localStorage.getItem('dd.token')")
    _, job = api("GET", f"/v1/jobs/{job_id}", token)
    path = "/v1/sessions/" + job["session"]["id"]
    _, session = api("GET", path, token)
    original = next(e for e in session["events"] if e["kind"] == "reading")
    latest = next(e for e in reversed(session["events"]) if e["kind"] == "correction")
    context.set_offline(True)
    try:
        api("POST", path + "/events", token, {
            "id": "01999724-7596-7707-8a20-fd53f31d5717",
            "kind": "correction",
            "payload": {
                "v": 1, "corrects_seq": original["seq"], "expected_result_id": latest["id"],
                "replacement": {
                    "v": 1, "for_card_seq": original["payload"]["for_card_seq"],
                    "quantity": {"value": 4.1, "unit": "uF"},
                },
            },
        })
    finally:
        context.set_offline(False)


def check_stale_conclusion(token, session_id, stale_card_seq):
    # Another phone could replace a proposal while this decision waits offline.
    try:
        api("POST", f"/v1/sessions/{session_id}/conclusion", token,
            {"event_id": "01999724-7596-7707-8a20-fd53f31d5777", "decision": "accept", "card_seq": stale_card_seq})
    except urllib.error.HTTPError as error:
        assert error.code == 409, (error.code, error.read()[:256])
    else:
        raise AssertionError("accepted a different proposal")


def sign_in_code(email):
    for _ in range(50):
        try:
            with urllib.request.urlopen(f"{base}/__e2e/code?email={email}", timeout=5) as reply:
                return reply.read().decode()
        except urllib.error.HTTPError:
            time.sleep(0.2)
    raise AssertionError("no sign-in code was queued")


def shot(page, name):
    if shots:
        page.wait_for_timeout(350)  # let entering animations settle
        page.screenshot(path=os.path.join(shots, f"{name}.png"))


def wait_for_motion(page):
    page.wait_for_function("document.getAnimations().every(a => a.playState !== 'running')", timeout=5_000)


def audit(page, name, *, external_script=False):
    if not axe:
        return
    # Measure settled screens: a half-faded toast or card is not what people read.
    wait_for_motion(page)
    if external_script:
        # The web form accepts same-origin scripts only.
        url = base + "/__e2e/axe.js"
        page.route(url, lambda route: route.fulfill(path=axe, content_type="text/javascript"), times=1)
        page.add_script_tag(url=url)
    else:
        page.add_script_tag(path=axe)
    found = page.evaluate("""async () => {
      const {violations} = await axe.run(document, {
        runOnly: {type: 'tag', values: ['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa']},
      });
      return violations.map(v => [v.id, v.impact, v.nodes.slice(0, 3).map(n =>
        [n.target.join(' '), n.html.slice(0, 160), (n.any[0] || n.all[0] || {}).message || ''])]);
    }""")
    if found:
        issues.append((name, found))


def step(name):
    print(f"· {name}", flush=True)


for page_fixture in day["pages"]:
    image = render_page(page_fixture)
    with tempfile.SpooledTemporaryFile() as buffer:
        image.save(buffer, "PNG")
        buffer.seek(0)
        put_object(page_fixture["key"], buffer.read(), "image/png")

camera = tempfile.TemporaryDirectory(prefix="ductdelta-camera-")
video = os.path.join(camera.name, "nameplate.y4m")
nameplate_video(video)
if shots:
    os.makedirs(shots, exist_ok=True)

def check_coverage_change(page, context, name, *targets):
    status = page.get_by_test_id("visit-connection")
    targets[0].scroll_into_view_if_needed()
    expect(status).to_contain_text("Synced", timeout=WAIT)
    positions = [target.bounding_box() for target in targets]
    for offline, label in [(True, "Offline"), (False, "Synced")]:
        context.set_offline(offline)
        expect(status).to_contain_text(label, timeout=WAIT)
        expect(status).to_be_in_viewport(ratio=1)
        for target, before in zip(targets, positions):
            after = target.bounding_box()
            assert all(abs(after[key] - before[key]) < 1 for key in before), (label, before, after)
        if offline:
            shot(page, name)


def resume_after_idle(page):
    page.evaluate("""async () => {
        const now = Date.now;
        Date.now = () => now() + 91000;
        try {
            window.dispatchEvent(new Event("visibilitychange"));
            await new Promise(requestAnimationFrame);
        } finally { Date.now = now; }
    }""")


def capture_visit_photo(page):
    shutter = page.get_by_test_id("shutter")
    allow = page.get_by_test_id("allow-camera")
    expect(allow.or_(shutter)).to_be_visible(timeout=WAIT)
    if allow.is_visible():
        allow.click()
    expect(shutter).to_be_enabled(timeout=WAIT)
    page.wait_for_function("""() => [...document.querySelectorAll('video')].some(
        video => video.videoWidth > 0 && video.readyState >= 2)""", timeout=WAIT)
    shutter.click()
    expect(shutter).to_have_count(0, timeout=WAIT)


def close_delayed_camera(page):
    step("release a camera that opens after the technician closes it")
    page.evaluate("""() => {
        const devices = navigator.mediaDevices;
        const original = Object.getOwnPropertyDescriptor(navigator, "mediaDevices");
        const camera = Object.assign(new EventTarget(), {
            enumerateDevices: () => devices.enumerateDevices(),
            getUserMedia: async options => {
                const stream = await devices.getUserMedia(options);
                window.lateTracks = stream.getTracks();
                return new Promise(resolve => { window.finishCamera = () => resolve(stream); });
            },
        });
        Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: camera });
        window.restoreCamera = () => {
            if (original) Object.defineProperty(navigator, "mediaDevices", original);
            else delete navigator.mediaDevices;
            window.finishCamera?.();
        };
    }""")
    try:
        page.get_by_role("button", name="Add photo", exact=True).click()
        page.wait_for_function("typeof window.finishCamera === 'function'", timeout=WAIT)
        expect(page.get_by_test_id("shutter")).to_be_disabled()
        page.get_by_test_id("camera-close").click()
        expect(page.get_by_test_id("shutter")).to_have_count(0)
    finally:
        page.evaluate("window.restoreCamera()")
    page.wait_for_function(
        "window.lateTracks.length && window.lateTracks.every(track => track.readyState === 'ended')",
        timeout=3500,
    )
    expect(page.get_by_role("button", name=re.compile("^Remove photo"))).to_have_count(0)


def attach_issue_photos(page):
    add = page.get_by_role("button", name="Add photo", exact=True)
    preview = page.get_by_role("button", name=re.compile("^View fault photo"))
    remove = page.get_by_role("button", name=re.compile("^Remove photo"))
    add.evaluate("el => el.scrollIntoView({block: 'end'})")
    for count in (1, 2, 3):
        add.click()
        capture_visit_photo(page)
        expect(remove).to_have_count(count)
        expect(preview.last).to_be_in_viewport(ratio=0.98)
        expect(remove.last).to_be_in_viewport(ratio=0.98)
    shot(page, "09a-review-photos")
    remove.last.click()
    expect(remove).to_have_count(2)
    page.get_by_role("button", name="View fault photo 2 of 2", exact=True).click()
    expect(page.get_by_role("img", name="Fault photo 2 of 2", exact=True)).to_be_visible(timeout=WAIT)
    page.get_by_role("button", name="Zoom in", exact=True).click()
    page.get_by_role("button", name="Previous photo", exact=True).click()
    expect(page.get_by_role("img", name="Fault photo 1 of 2", exact=True)).to_be_visible(timeout=WAIT)
    page.keyboard.press("Escape")
    expect(page.get_by_role("button", name="Remove photo 2 of 2", exact=True)).to_be_enabled()
    expect(remove).to_have_count(2)
    page.get_by_role("button", name="Close without diagnosis", exact=True).click()
    expect(page.get_by_text("Continue without attachments?", exact=True)).to_be_visible()
    page.get_by_role("button", name="Back to the issue", exact=True).click()
    expect(remove).to_have_count(2)


def open_private_photo(page, button, url):
    replies = []

    def finished(response):
        if not url.fullmatch(response.url):
            return False
        replies.append(response)
        return response.status != 429

    with page.expect_response(finished, timeout=WAIT) as loaded:
        button.click()
    result = loaded.value
    assert len(replies) <= 3 and all(r.headers.get("retry-after") == "1" for r in replies[:-1])
    assert result.status == 200, [r.status for r in replies]
    assert result.headers["cache-control"] == "private, no-store"
    assert result.headers["x-content-type-options"] == "nosniff"
    return result


def recover_expired_visit_photo(page):
    step("check the original visit photo offline after the server removes its upload")

    def expire(route):
        change, = route.request.post_data_json["mutations"]
        assert change["body"]["kind"] == "photo" and change["body"]["id"] == change["id"]
        key = change["body"]["payload"]["key"]
        expire_uploaded_photo(page, key)
        route.continue_()

    page.route("**/v1/sync", expire, times=1)
    with page.expect_response(sync_reply, timeout=WAIT) as refused:
        page.context.set_offline(False)
    result, = sync_results(refused.value)
    assert (result["status"], result["problem"]["code"]) == (404, "upload_not_found")
    photo, = refused.value.request.post_data_json["mutations"]
    original = photo["body"]["payload"]["key"]
    entry = page.get_by_test_id("visit-connection")
    expect(entry).to_contain_text("1 to review", timeout=WAIT)
    entry.click()
    card = page.get_by_test_id("attention-" + photo["id"])
    visit = "Harbor View Dental · S/N AC2291047"
    expect(card).to_contain_text(visit, timeout=WAIT)
    retry = card.get_by_test_id("attention-retry")
    expect(retry).to_be_enabled(timeout=WAIT)
    page.context.set_offline(True)
    expect(retry).to_be_disabled(timeout=WAIT)
    expect(card).to_contain_text(visit)
    show = card.get_by_role("button", name="View visit photo", exact=True)
    expect(show).to_be_in_viewport(ratio=0.99)
    expect(card).not_to_contain_text(original)
    shot(page, "10da-review-visit-photo")
    audit(page, "expired visit photo")
    show.click()
    image = page.get_by_role("img", name="Visit photo", exact=True)
    expect(image).to_be_visible(timeout=WAIT)
    assert image.evaluate("async img => {await img.decode(); return img.naturalWidth > 0}")
    page.get_by_role("button", name="Zoom in", exact=True).click()
    shot(page, "10db-review-zoom")
    page.get_by_role("button", name="Close photo", exact=True).click()
    expect(retry).to_be_in_viewport(ratio=0.99)
    details = card.get_by_test_id("attention-details")
    details.click()
    expect(card.get_by_text("Evidence", exact=True)).to_be_visible(timeout=WAIT)
    expect(card.get_by_text("Visit photo", exact=True)).to_be_visible()
    expect(card).not_to_contain_text(original)
    details.click()
    page.context.set_offline(False)
    expect(retry).to_be_enabled(timeout=WAIT)
    with page.expect_response(sync_reply, timeout=WAIT) as replay:
        retry.click()
    accepted, = sync_results(replay.value)
    assert accepted["status"] == 201
    repeated, = replay.value.request.post_data_json["mutations"]
    replacement = repeated["body"]["payload"]["key"]
    assert replacement and replacement != original
    photo["body"]["payload"]["key"] = replacement
    assert repeated == photo, "Only the expired photo key may change on retry"
    expect(page.get_by_text("Nothing to review", exact=True)).to_be_visible(timeout=WAIT)
    page.go_back()


def check_visit_photos(page, context, confirmed_issue):
    step("inspect a visit photo offline, then reopen the confirmed photos")
    history = page.get_by_test_id("session-history")
    log = page.get_by_test_id("visit-notes")
    close = page.get_by_role("button", name="Close photo", exact=True)
    open_visit = log.get_by_role("button", name="View visit photo", exact=True)
    open_fault = log.get_by_role("button", name="View fault photos", exact=True)

    def verify_image(label):
        expect(page.get_by_role("button", name="Fit photo", exact=True)).to_be_visible(timeout=WAIT)
        image = page.get_by_role("img", name=label, exact=True)
        expect(image).to_be_visible(timeout=WAIT)
        assert image.evaluate("el => el.complete && el.naturalWidth > 0 && el.naturalHeight > 0")
        page.get_by_role("button", name="Zoom in", exact=True).click()
        expect(page.get_by_role("button", name="Fit photo")).to_be_in_viewport(ratio=0.99)

    context.set_offline(True)
    page.get_by_test_id("take-photo").click()
    capture_visit_photo(page)
    history.click()
    expect(log).to_contain_text("Saved on this phone", timeout=WAIT)
    issue = page.get_by_test_id("visit-issue")
    expect(issue.get_by_text(confirmed_issue, exact=True)).to_be_visible(timeout=6000)
    expect(issue).to_contain_text("AC2291047")
    shot(page, "10c-visit-issue")
    open_visit.click(timeout=6000)
    expect(log).not_to_be_visible()
    verify_image("Visit photo")
    shot(page, "10d-local-photo")
    page.keyboard.press("Escape")
    expect(open_visit).to_be_in_viewport()
    open_fault.click()
    expect(page.get_by_text("Reconnect to view this photo.", exact=True)).to_be_visible()
    close.click()
    page.get_by_role("button", name="Close sheet", exact=True).click()
    recover_expired_visit_photo(page)
    history.click()
    expect(log).not_to_contain_text("Saved on this phone", timeout=WAIT)
    # A reconnect can exhaust the same allowance as a private photo read.
    # A one-second refusal should not require another tap.
    first = re.compile(re.escape(base) + r"/v1/sessions/[^/]+/events/[^/]+/photos/1")
    page.route(first, lambda route: route.fulfill(
        status=429, headers={"Retry-After": "1"}, json={"code": "rate_limited"},
    ), times=1)
    response = open_private_photo(page, open_fault, first)
    assert response.headers["content-type"] == "image/jpeg"
    verify_image("Fault photo 1 of 2")
    previous_photo = page.get_by_role("button", name="Previous photo", exact=True)
    next_photo = page.get_by_role("button", name="Next photo", exact=True)
    expect(previous_photo).to_be_disabled()
    expect(next_photo).to_be_enabled()
    expect(previous_photo).to_have_css("opacity", "0.5")
    page.route("**/events/*/photos/2", lambda route: route.abort("connectionreset"), times=1)
    next_photo.click()
    retry = page.get_by_role("button", name="Retry photo", exact=True)
    expect(retry).to_be_visible(timeout=WAIT)
    expect(page.get_by_role("img", name="Fault photo 1 of 2")).to_have_count(0)
    # With a longer wait the phone must offer a timed, manual retry.
    page.route("**/events/*/photos/2", lambda route: route.fulfill(
        status=429, headers={"Retry-After": "2"}, json={"code": "rate_limited"},
    ), times=1)
    retry.click()
    waiting = page.get_by_role("button", name=re.compile("^Try again in "))
    expect(waiting).to_be_disabled(timeout=WAIT)
    expect(close).to_be_enabled()
    expect(retry).to_be_enabled(timeout=WAIT)
    retry.click()
    verify_image("Fault photo 2 of 2")
    shot(page, "10e-fault-photo")
    audit(page, "visit photo")
    expect(next_photo).to_be_disabled()
    expect(next_photo).to_have_css("opacity", "0.5")
    expect(previous_photo).to_have_css("opacity", "1")
    previous_photo.click()
    verify_image("Fault photo 1 of 2")
    close.click()
    expect(open_fault).to_be_in_viewport()
    expect(log).to_contain_text("2 fault photos")
    page.get_by_role("button", name="Close sheet", exact=True).click()


def review_report(page, context, job_id, token):
    step("read a transcript link, edit the completed report and recover a lost save reply")
    _, job = api("GET", f"/v1/jobs/{job_id}", token)
    path = "/v1/fix-records/" + job["fix_record_id"]
    report = base + "/fix/" + job["fix_record_id"]
    _, original = api("GET", path, token)
    page.goto(report + "?view=transcript")
    expect(page.get_by_text("Session transcript", exact=True)).to_be_visible(timeout=WAIT)
    serial = page.get_by_text("S/N AC2291047", exact=True).filter(visible=True)
    expect(serial).to_be_visible(timeout=WAIT)
    expect(page.get_by_text(re.compile("Measure the fan side")).first).to_be_visible(timeout=WAIT)
    saved = page.get_by_test_id("visit-notes")
    expect(saved).to_contain_text("Spare key with reception")
    expect(saved).to_contain_text("The page covers another part")
    expect(saved).not_to_contain_text("Saved on this phone")
    expect(page.get_by_text(re.compile("Earlier answers.*2[.]1.*3[.]1"))).to_be_visible()
    saved.get_by_role("button", name="View visit photo", exact=True).click()
    expect(page.get_by_role("button", name="Fit photo", exact=True)).to_be_visible(timeout=WAIT)
    expect(page.get_by_role("img", name="Visit photo", exact=True)).to_be_visible(timeout=WAIT)
    page.get_by_role("button", name="Close photo", exact=True).click()
    shot(page, "16c-transcript")
    audit(page, "session transcript")
    page.get_by_role("button", name="View repair", exact=True).click()
    expect(page).to_have_url(report, timeout=8000)
    expect(serial).to_be_visible(timeout=WAIT)
    expect(page.get_by_test_id("repair-evidence")).to_contain_text("Within range", timeout=WAIT)

    # The outgoing page can refresh as the app resumes. Start the saved
    # copy check with the new page's first read, and delay its retries too.
    pending = []
    checking_copy = False

    def opening_report(frame):
        nonlocal checking_copy
        checking_copy = frame == page.main_frame and frame.url == report

    def delay_report(route):
        if checking_copy:
            pending.append(route)
        else:
            route.continue_()

    page.route(base + path, delay_report)
    page.once("framenavigated", opening_report)
    with page.expect_request(lambda req: checking_copy and req.url == base + path, timeout=WAIT):
        page.reload()
    copy = page.get_by_text(re.compile("^Showing the copy saved"))
    expect(copy).to_be_in_viewport(ratio=0.98, timeout=3500)
    expect(page.get_by_test_id("repair-evidence")).to_contain_text("Within range", timeout=WAIT)
    edit = page.get_by_role("button", name="Edit report")
    expect(edit).to_have_count(0)
    shot(page, "16c-checking-report")
    # Removing the handler first can release a paused request in Chromium.
    checking_copy = False
    with page.expect_response(lambda res: res.url == base + path and res.ok, timeout=WAIT):
        for route in pending:
            route.continue_()
    page.unroute(base + path, delay_report)
    expect(copy).to_have_count(0, timeout=WAIT)
    edit.click()
    save = page.get_by_test_id("save-report")
    action = page.get_by_test_id("fix-action")
    expect(action).to_have_value(original["action"], timeout=WAIT)
    expect(serial).to_be_visible(timeout=WAIT)
    expect(save).to_be_disabled()
    action.fill(original["action"] + " ")
    expect(save).to_be_disabled()
    changed = original["action"] + ". Confirmed with the site manager."
    action.fill(changed)
    page.go_back()
    discard = page.get_by_test_id("discard-report-edits")
    expect(discard).to_be_visible(timeout=WAIT)
    expect(discard.get_by_role("button", name="Keep editing")).to_be_in_viewport(ratio=1)
    shot(page, "16cb-leave-edit")
    audit(page, "leave report edit")
    discard.get_by_role("button", name="Keep editing").click()
    expect(action).to_have_value(changed)
    check = page.get_by_test_id("recheck")
    expect(check).to_contain_text("5 µF after repair")
    page.get_by_role("button", name="Remove follow-up reading").click()
    expect(check).to_contain_text("Add a follow-up reading")
    page.get_by_role("button", name="Restore follow-up reading").click()
    expect(check).to_contain_text("5 µF after repair")
    page.get_by_role("button", name=re.compile("^Codes & notes")).click()
    notes = page.get_by_label("Service notes", exact=True)
    expect(notes).to_have_value("")
    added = "Checked with the site manager after the repair."
    notes.fill(added)
    shot(page, "16ca-edit-check")
    context.set_offline(True)
    expect(save).to_be_disabled(timeout=WAIT)
    expect(action).to_have_value(changed)
    context.set_offline(False)
    expect(save).to_be_enabled(timeout=WAIT)
    edits = []
    held = []
    before_retry = 0

    def saving(request):
        return request.method == "PATCH" and request.url == base + path

    def lose_commit(patch):
        nonlocal before_retry
        response = patch.fetch()
        if response.status == 429:
            # The limiter runs before dispatch. Let the phone retry and
            # drop only the first reply that committed an edit.
            assert response.headers.get("retry-after") == "1" and len(edits) < 3
            return patch.fulfill(response=response)
        assert response.status == 200, response.status
        before_retry = len(edits)
        patch.abort("connectionreset")

    def lost_patch(route):
        request = route.request
        if not saving(request):
            return route.continue_()
        edits.append((request.headers["idempotency-key"], request.headers["if-match"], request.post_data))
        if len(edits) == 1:
            held.append(route)
            return
        if not before_retry:
            return lose_commit(route)
        # The manual retry should reach the server and browser directly.
        return route.continue_()

    page.route(base + path, lost_patch)
    with page.expect_request(saving, timeout=WAIT):
        save.click()
    expect(action).not_to_be_editable()
    expect(notes).not_to_be_editable()
    expect(page.get_by_role("button", name="Remove follow-up reading")).to_be_disabled()
    page.go_back()
    expect(discard).to_have_count(0)
    expect(action).to_have_value(changed)
    lose_commit(held[0])
    expect(page.get_by_text("No connection. Reconnect and try again.", exact=True)).to_be_in_viewport(ratio=0.99, timeout=WAIT)
    expect(action).to_be_editable()
    expect(notes).to_be_editable()
    expect(action).to_have_value(changed)
    shot(page, "16d-retry-edit")
    save.click()
    expect(page.get_by_text(changed, exact=True)).to_be_visible(timeout=WAIT)
    page.unroute(base + path)
    assert 1 <= before_retry <= 3 and 1 <= len(edits) - before_retry <= 3
    assert len(set(edits)) == 1
    _, edited = api("GET", path, token)
    assert edited["version"] == original["version"] + 1 and edited["action"] == changed
    assert edited["notes"] == original["notes"] + "\n" + added
    expect(page.get_by_test_id("repair-evidence")).to_contain_text("Within range", timeout=WAIT)
    expect(save).to_have_count(0, timeout=WAIT)
    expect(page.get_by_text(added, exact=True)).to_be_visible()
    before_track = page.get_by_test_id("reading-track-before").bounding_box()
    after_track = page.get_by_test_id("reading-track-after").bounding_box()
    assert before_track and after_track
    for edge in ("x", "width"):
        assert abs(before_track[edge] - after_track[edge]) < 1, (before_track, after_track)
    shot(page, "16e-report")
    audit(page, "edited repair")

    step("spot a newer service report when returning to an unfinished edit")
    # A read made on entering the editor can still be in flight when the
    # technician switches apps. Do not join it on return after a lead edit.
    opening_read = []
    page.route(base + path, lambda route: opening_read.append(route), times=1)
    with page.expect_request(base + path, timeout=WAIT):
        page.get_by_role("button", name="Edit report").click()
    expect(action).to_have_value(changed, timeout=WAIT)
    draft = "Notes entered on this phone"
    action.fill(draft)
    latest = changed + " Filter inspected."
    api("PATCH", path, token, {"action": latest}, {"If-Match": f'"{edited["version"]}"'})
    with page.expect_response(base + path, timeout=WAIT):
        resume_after_idle(page)
    opening_read[0].fulfill(json=edited)
    expect(save).to_have_count(0, timeout=WAIT)
    expect(action).to_have_value(draft)
    expect(page.get_by_text("This report changed while you were editing.", exact=False)).to_be_in_viewport(ratio=0.99, timeout=WAIT)
    saved = page.get_by_test_id("saved-repair")
    expect(saved.get_by_text(latest, exact=True)).to_be_visible(timeout=5000)
    expect(saved.get_by_text(original["root_cause"], exact=True)).to_be_visible()
    page.get_by_role("button", name="Copy my edits").click()
    copied = page.evaluate("navigator.clipboard.readText()")
    assert draft in copied and latest not in copied and original["root_cause"] in copied
    shot(page, "16f-newer-report")
    page.get_by_role("button", name="View updated report", exact=True).click()
    discard.get_by_role("button", name="Discard edits", exact=True).click()
    expect(saved).to_have_count(0, timeout=WAIT)
    expect(page.get_by_text(latest, exact=True)).to_be_visible(timeout=WAIT)
    expect(page.get_by_test_id("repair-evidence")).to_contain_text("Within range", timeout=WAIT)

    step("compare both reports after a stale save even if the next request fails")
    page.get_by_role("button", name="Edit report").click()
    expect(action).to_have_value(latest, timeout=WAIT)
    action.fill(draft)
    _, previous = api("GET", path, token)
    note = "Checked again by the service lead"
    api("PATCH", path, token, {"notes": note}, {"If-Match": f'"{previous["version"]}"'})
    attempts = []

    def stale_save(route):
        request = route.request
        if request.method == "GET":
            return route.abort()
        assert request.method == "PATCH"
        attempts.append((time.monotonic(), request.headers["if-match"],
                         request.headers["idempotency-key"], request.post_data))
        if len(attempts) == 1:
            return route.fulfill(status=429, headers={"Retry-After": "1"}, json={"code": "rate_limited"})
        return route.continue_()

    page.route(base + path, stale_save)
    with page.expect_response(lambda r: r.url == base + path and r.status == 412, timeout=8000):
        save.click()
    assert 2 <= len(attempts) <= 3
    assert attempts[1][0] - attempts[0][0] >= 0.98
    assert attempts[0][1] == f'"{previous["version"]}"'
    assert all(item[1:] == attempts[0][1:] for item in attempts[1:])
    expect(saved.get_by_text(note, exact=True)).to_be_visible(timeout=5000)
    expect(action).to_have_value(draft)
    expect(save).to_have_count(0)
    page.get_by_role("button", name="Copy my edits").click()
    copied = page.evaluate("navigator.clipboard.readText()")
    assert draft in copied and note not in copied and edited["notes"] in copied
    shot(page, "16g-conflict")
    audit(page, "repair conflict")
    page.unroute(base + path)
    page.get_by_role("button", name="View updated report", exact=True).click()
    discard.get_by_role("button", name="Discard edits", exact=True).click()
    expect(saved).to_have_count(0, timeout=WAIT)
    expect(page.get_by_text(note, exact=True)).to_be_visible(timeout=WAIT)

    page.get_by_role("button", name=re.compile("^Back to (history|job)")).click()
    job = page.get_by_test_id("job-primary").filter(visible=True)
    expect(page.get_by_text("Past visits", exact=True).or_(job).first).to_be_visible(timeout=WAIT)
    # Opening the old close link replaces the whole document. Verify the
    # returned job has finished rendering before leaving that screen.
    if job.is_visible():
        check_job_identity(page)


def check_refused_headers(page, context):
    step("remove the customer name and record actions on a live access refusal")
    visit, asset = day["diagnose_job"], day["asset"]
    job = f"/job/{visit}"
    for screen, path, name, action, offline in [
        (job, f"/jobs/{visit}", "Harbor View Dental", "Manage job",
         page.get_by_test_id("sync-banner").get_by_text("Offline", exact=True)),
        (job + "/start", f"/jobs/{visit}", "Harbor View Dental", None,
         page.get_by_text("You are offline", exact=True)),
        (f"/asset/{asset}", f"/assets/{asset}", "AR-48TC", "Service history",
         page.get_by_text(re.compile("^Showing the copy saved"))),
    ]:
        url = f"{base}/v1{path}"
        # A saved header can appear while the initial request is still in
        # flight. Let the live read finish before refusing the next one.
        with page.expect_request_finished(lambda request: request.url == url, timeout=WAIT) as opened:
            page.goto(base + screen)
        assert opened.value.response().status == 200
        detail = page.get_by_text(name, exact=True).filter(visible=True)
        expect(detail.first).to_be_visible(timeout=WAIT)
        if action:
            button = page.get_by_role("button", name=action, exact=True)
            expect(button.first).to_be_visible(timeout=WAIT)
        expect(offline).to_have_count(0, timeout=WAIT)
        context.set_offline(True)
        expect(offline).to_be_visible(timeout=WAIT)
        page.route(url, lambda route: route.fulfill(status=403, json={"code": "forbidden"}))
        with page.expect_response(url, timeout=WAIT) as denied:
            context.set_offline(False)
        assert denied.value.status == 403
        expect(page.get_by_test_id("record-unavailable")).to_be_visible(timeout=WAIT)
        page.unroute(url)
        expect(detail).to_have_count(0)
        if action:
            expect(button).to_have_count(0)


def check_day_identity(page):
    row = page.get_by_test_id(f"job-{day['diagnose_job']}")
    expect(row).to_contain_text("Harbor View Dental", timeout=WAIT)
    expect(row).to_contain_text("AC2291047", timeout=WAIT)
    expect(row.locator('img[src*="/assets/assets/studio."]')).to_have_count(0)


def check_job_identity(page):
    expect(page.get_by_text("AC2291047", exact=False).filter(visible=True).first).to_be_visible(timeout=WAIT)
    expect(page.locator('img[src*="/assets/assets/studio."]:visible')).to_have_count(0)


def check_saved_history(page):
    step("open the saved visit when its report has not been downloaded")
    page.route("**/v1/jobs**", lambda route: route.abort("internetdisconnected"))
    page.goto(base + "/history")
    expect(page.get_by_text("Saved visits", exact=True)).to_be_visible(timeout=WAIT)
    shot(page, "03-saved-visits")
    audit(page, "saved visits")
    page.get_by_text("Weak cooling in the afternoon", exact=True).click()
    expect(page.get_by_test_id("job-primary")).to_contain_text("Reconnect for fix record", timeout=WAIT)
    expect(page.get_by_test_id("job-primary")).to_be_disabled()
    expect(page.get_by_text("1200 Harbor Way", exact=True)).to_be_visible()
    check_job_identity(page)
    shot(page, "03-saved-job")
    audit(page, "saved job without its report")
    page.unroute("**/v1/jobs**")
    page.goto(base + "/")
    expect(page.get_by_test_id("finished-jobs")).to_be_visible(timeout=WAIT)
    check_day_identity(page)


def check_unit_picker(page):
    page.get_by_test_id("choose-asset").click(timeout=WAIT)
    page.get_by_test_id("asset-search").fill("1200 Harbor")
    unit = page.get_by_test_id("asset-" + day["asset"])
    expect(unit).to_contain_text("1200 Harbor Way", timeout=WAIT)
    serial = unit.get_by_text("S/N AC2291047", exact=True)
    expect(serial).to_be_visible()
    assert serial.evaluate("el => el.scrollWidth <= el.clientWidth + 1 && el.scrollHeight <= el.clientHeight + 1")
    shot(page, "04a-unit-picker")
    page.get_by_role("button", name="Close sheet", exact=True).click()


def reload_created_job(page):
    # Start a real reload the instant the phone shows the saved job. The
    # outgoing page can still paint while the next document is in transit.
    job_url = re.compile(re.escape(base) + r"/job/[0-9a-f-]+$")

    def delay_document(route):
        assert route.request.resource_type == "document"
        time.sleep(0.170)
        route.continue_()

    page.route(job_url, delay_document, times=1)
    page.evaluate("""() => {
        window.watchingJob = true;
        sessionStorage.removeItem("departingSync");
        const saved = new MutationObserver(() => {
            if (!document.querySelector('[data-testid="job-primary"]')) return;
            saved.disconnect();
            const send = window.fetch;
            window.fetch = function (input, options) {
                if (new URL(input.url || input, location.href).pathname === "/v1/sync") {
                    sessionStorage.setItem("departingSync", "yes");
                }
                return send.call(this, input, options);
            };
            location.reload();
        });
        saved.observe(document, { childList: true, subtree: true });
    }""")
    with page.expect_response(lambda res: res.request.is_navigation_request() and job_url.fullmatch(res.url), timeout=WAIT):
        page.get_by_test_id("create-job").click()
    page.wait_for_function("!window.watchingJob", timeout=WAIT)
    expect(page.get_by_test_id("job-primary")).to_be_visible(timeout=WAIT)
    assert not page.evaluate("sessionStorage.getItem('departingSync')"), "Outgoing page started a sync during reload"
    return page.url.rsplit("/", 1)[-1]


def manual_visit(page, context):
    step("keep a site through a restart and link equipment without signal")
    page.goto(base + "/")
    page.get_by_test_id("new-job").click(timeout=WAIT)
    page.get_by_test_id("choose-site").click()
    page.get_by_test_id("new-site").click()
    site = "Orchard Lane Test Kitchen"
    page.get_by_test_id("site-name").fill(site)
    page.get_by_test_id("site-address").fill("2 Orchard Lane")
    page.get_by_test_id("add-site").click()
    page.get_by_test_id("reported-fault").fill("Poor airflow in kitchen")
    job_id = reload_created_job(page)
    expect(page.get_by_role("heading", name=site, exact=True).first).to_be_visible(timeout=WAIT)
    expect(page.get_by_text("2 Orchard Lane", exact=True)).to_be_visible()
    context.set_offline(True)
    check_unit_picker(page)
    page.get_by_role("button", name="Enter details manually").click()
    expect(page.get_by_test_id("site-chosen")).to_contain_text(site, timeout=WAIT)
    step("check a typed serial against units saved on this phone")
    page.get_by_test_id("make").fill("aurora comfort ")
    page.get_by_test_id("serial").fill("AC2291047")
    page.get_by_role("button", name="Review matching unit").click(timeout=6000)
    expect(page.get_by_text("Harbor View Dental · S/N AC2291047", exact=True)).to_be_visible()
    expect(page.get_by_text("Saved on this phone", exact=True)).to_be_visible()
    expect(page.get_by_test_id("use-existing")).to_be_in_viewport(ratio=1)
    shot(page, "20b-match-offline")
    audit(page, "matching unit offline")
    page.get_by_role("button", name="It is a different unit").click()
    expect(page.get_by_test_id("site-chosen")).to_contain_text(site)
    page.get_by_test_id("make").fill("Aurora")
    page.get_by_test_id("model").fill("AR-48TC")
    serial = "SYNTH-481-AC02T04FF3819234258294420130Q198XR000820"
    page.get_by_test_id("serial").fill(serial)
    page.get_by_test_id("save-unit").click()
    expect(page.get_by_test_id("close-without-session")).to_be_visible(timeout=WAIT)
    expect(page.get_by_text(serial, exact=True)).to_be_visible()
    shot(page, "20c-manual-unit-offline")
    audit(page, "manual unit offline")
    info = page.get_by_label("Job information", exact=True)
    expect(info).to_be_visible()
    if info.evaluate("el => el.scrollHeight > el.clientHeight"):
        info.focus()
        expect(info).to_be_focused()
        info.press("End")
        expect(page.get_by_text(serial, exact=True)).to_be_in_viewport(ratio=1)
    page.go_back()
    queued = page.get_by_test_id(f"job-{job_id}")
    expect(queued).to_contain_text(site, timeout=WAIT)
    expect(queued).to_contain_text("Waiting to send")
    queued.click()
    page.get_by_test_id("close-without-session").click()
    step("focus the first invalid repair field and record the manual repair offline")
    cause = page.get_by_test_id("fix-root-cause")
    action = page.get_by_test_id("fix-action")
    save = page.get_by_test_id("submit-fix")
    cause.fill("Clogged filter")
    save.click()
    expect(action).to_be_focused()
    action.fill("Replaced the filter")
    page.get_by_test_id("service-restored").click()
    page.get_by_test_id("fix-verification").fill("Airflow restored")
    page.get_by_role("button", name="Parts", exact=True).click()
    expect(page.get_by_test_id("add-part")).to_be_in_viewport(ratio=0.98)
    page.get_by_test_id("add-part").click()
    number = page.get_by_label("Part number", exact=True)
    expect(number).to_be_in_viewport(ratio=0.98)
    missing_part = page.get_by_text("Enter a part number or remove this part.", exact=True)
    expect(missing_part).to_have_count(0)
    # A technician may fix a later error before the missing Work completed
    # field. Keep the correction together during both keyboard transitions.
    action.fill("")
    save.click()
    expect(action).to_be_focused()
    expect(missing_part).to_have_count(1)
    expect(number).to_have_attribute("aria-invalid", "true")
    expect(number).to_have_accessible_description("Enter a part number or remove this part.")
    expect(page.get_by_label("Description", exact=True)).to_have_accessible_description("Optional")
    full_screen = page.viewport_size
    number.evaluate("el => el.scrollIntoView({block: 'center'})")
    number.click()
    page.set_viewport_size({**full_screen, "height": 365})
    expect(number).to_be_focused()
    expect(missing_part).to_be_in_viewport(ratio=0.98)
    qty = page.get_by_label("Qty", exact=True)
    qty.click()
    number.evaluate("el => el.scrollIntoView({block: 'end'})")
    number.click()
    expect(number).to_be_focused()
    expect(missing_part).to_be_in_viewport(ratio=0.98)
    expect(save).to_be_in_viewport(ratio=0.98)
    shot(page, "20ca-second-field")
    page.set_viewport_size(full_screen)
    action.fill("Replaced the filter")
    number.fill("FL-123")
    expect(number).not_to_have_attribute("aria-invalid", "true")
    expect(number).to_have_accessible_description("")
    qty.fill("99999999,99")
    assert qty.evaluate("field => field.scrollWidth <= field.clientWidth + 1"), "valid quantity clipped"
    qty.fill("1.001")
    parts = page.get_by_role("button", name="Parts", exact=True)
    parts.click()
    expect(qty).to_have_count(0)
    save.click()
    expect(qty).to_be_focused()
    expect(page.get_by_text("Use up to 2 decimal places.", exact=True)).to_be_in_viewport(ratio=0.98)
    parts.click()
    expect(qty).to_have_count(0)
    save.click()
    expect(qty).to_be_focused()
    qty.fill("2")
    expect(qty).to_be_focused()
    # The form may have much less space than the full display.
    full_screen = page.viewport_size
    page.set_viewport_size({**full_screen, "height": 408})
    page.get_by_test_id("add-part").click()
    part_number = page.get_by_label("Part number, part 2", exact=True)
    expect(part_number).to_be_in_viewport(ratio=0.98)
    expect(missing_part).to_have_count(0)
    part_number.fill("Remove this")
    remove = page.get_by_role("button", name="Remove part 2", exact=True)
    remove.click()
    page.get_by_test_id("add-part").click()
    part_number.fill("Second part")
    expect(page.get_by_label("Part number, part 1", exact=True)).to_have_value("FL-123")
    expect(part_number).to_have_value("Second part")
    remove.click()
    expect(number).to_have_value("FL-123")

    step("check refrigerant quantities and restore a decimal comma in the offline draft")
    page.get_by_role("button", name="Refrigerant", exact=True).click()
    page.get_by_role("button", name="Add refrigerant", exact=True).click()
    gas = page.get_by_label("Type", exact=True)
    expect(gas).to_be_in_viewport(ratio=0.98)
    gas.fill("r-410a")
    charged = page.get_by_label("Charged (lb)", exact=True)
    save.click()
    expect(charged).to_be_focused()
    expect(charged).to_be_in_viewport(ratio=0.98)
    amount_error = page.get_by_text("Enter lb recovered or charged.", exact=True)
    expect(amount_error).to_be_in_viewport(ratio=0.98)
    # The keyboard can reduce the usable area after the input takes focus.
    page.set_viewport_size({**full_screen, "height": 343})
    expect(charged).to_be_focused()
    expect(charged).to_be_in_viewport(ratio=0.98)
    expect(amount_error).to_be_in_viewport(ratio=0.98)
    charged.fill("999999.99")
    assert charged.evaluate("field => field.scrollWidth <= field.clientWidth + 1"), "valid weight clipped"
    charged.fill("0,25")
    expect(amount_error).to_have_count(0)
    page.set_viewport_size(full_screen)
    page.get_by_label("Service notes", exact=True).fill("Checked airflow")
    codes = page.get_by_role("button", name="Fault codes", exact=True)
    codes.evaluate("el => el.scrollIntoView({block: 'end'})")
    codes.click()
    entry = page.get_by_label("Add a fault code", exact=True)
    expect(entry).to_be_in_viewport(ratio=0.98)
    expect(codes).to_have_attribute("aria-expanded", "true")
    entry.fill("E" * 39 + "ß")
    add = page.get_by_role("button", name="Add", exact=True)
    expect(add).to_be_disabled()
    entry.press("Enter")
    expect(entry).to_have_value("E" * 39 + "ß")
    entry.fill("W" * 41)
    page.get_by_test_id("submit-fix").click()
    expect(entry).to_be_focused()
    expect(entry).to_have_value("W" * 41)
    expect(page.get_by_text("Use at most 40 characters per fault code.", exact=True)).to_be_in_viewport()
    code = "W" * 40
    entry.fill(code)
    page.set_viewport_size({**full_screen, "height": 380})
    entry.evaluate("el => el.scrollIntoView({block: 'end'})")
    add.click()
    expect(entry).to_be_in_viewport(ratio=0.98)
    expect(add).to_be_in_viewport(ratio=0.98)
    page.set_viewport_size(full_screen)
    remove = page.get_by_role("button", name="Remove fault code " + code, exact=True)
    remove.evaluate("el => el.scrollIntoView({block: 'center'})")
    expect(remove).to_be_in_viewport(ratio=0.98)
    expect(remove).to_contain_text(code)
    assert remove.evaluate("el => el.scrollWidth <= el.clientWidth + 1")
    shot(page, "20ca-full-fault-code")
    remove.click()
    expect(remove).to_have_count(0)
    entry.fill("e9")
    page.get_by_role("button", name="Keep job open").click()
    expect(page.get_by_test_id("job-primary")).to_contain_text("Resume repair draft", timeout=WAIT)
    page.go_back()
    expect(queued).to_contain_text("Repair draft", timeout=WAIT)
    shot(page, "20d-draft-on-day")
    queued.click()
    page.get_by_test_id("job-primary").click()
    expect(cause).to_have_value("Clogged filter")
    expect(action).to_have_value("Replaced the filter")
    expect(page.get_by_label("Service notes", exact=True)).to_have_value("Checked airflow")
    expect(page.get_by_label("Add a fault code", exact=True)).to_have_value("e9")
    page.get_by_role("button", name="Parts", exact=True).click()
    expect(qty).to_have_value("2")
    page.get_by_role("button", name="Refrigerant", exact=True).click()
    expect(charged).to_have_value("0,25")
    shot(page, "20d-manual-repair")
    audit(page, "manual repair")
    save.click()
    page.get_by_role("button", name="Back to jobs").click(timeout=WAIT)
    expect(queued).to_contain_text("Closing", timeout=WAIT)
    context.set_offline(False)
    page.get_by_role("tab", name="Profile").click()
    expect(page.get_by_text("Everything synced")).to_be_visible(timeout=WAIT)
    token = page.evaluate("localStorage.getItem('dd.token')")
    _, job = api("GET", f"/v1/jobs/{job_id}", token)
    assert job["asset"]["site_name"] == site and job["asset"]["serial"] == serial
    assert job["status"] == "closed" and len(job["fix_record_ids"]) == 1, job
    _, fix = api("GET", "/v1/fix-records/" + job["fix_record_id"], token)
    assert fix["asset_id"] == job["asset_id"] and fix["root_cause"] == "Clogged filter"
    assert fix["parts_used"][0]["quantity"] == 2 and fix["notes"] == "Verification: Airflow restored\nChecked airflow"
    assert fix["refrigerant"] == [{"refrigerant": "R-410A", "recovered_lb": 0, "charged_lb": 0.25}], fix
    assert fix["fault_codes"] == ["E9"], fix
    expect(page.get_by_test_id("profile-initials").last).to_have_text("AR")
    page.get_by_role("tab", name="Day").click()
    expect(page.get_by_test_id("latest-report")).to_contain_text(site, timeout=WAIT)
    expect(page.get_by_role("heading", name="Open jobs", exact=True)).to_be_visible()
    expect(page.get_by_text("Next visit", exact=True)).to_have_count(0)
    shot(page, "20e-open-jobs")
    audit(page, "open jobs")
    # Day can render before the tab's history.back() finishes. A forced
    # full-page navigation during that traversal would itself be undone.
    expect(page).to_have_url(base + "/", timeout=WAIT)
    page.goto(f"{base}/job/{job_id}")
    code = page.get_by_text(serial, exact=True)
    expect(code).to_be_visible(timeout=WAIT)
    code.scroll_into_view_if_needed()
    expect(code).to_be_in_viewport(ratio=1)
    assert code.evaluate("el => el.clientWidth + 1 >= el.scrollWidth && el.clientHeight + 1 >= el.scrollHeight")
    shot(page, "20ea-serial")
    return job["asset_id"]


def sync_reply(response):
    # A one-second limit has no mutation results. The phone must retry the
    # original batch itself, within the same deadline as a normal save.
    return response.url == base + "/v1/sync" and not (
        response.status == 429 and response.headers.get("retry-after") == "1"
    )


def sync_results(response):
    assert response.ok, ("sync failed", response.status, response.headers.get("retry-after"))
    return response.json()["results"]


def recover_expired_nameplate(page, held):
    step("recover a nameplate after overnight cleanup without scanning the unit again")
    submitted = held.request.post_data_json["mutations"]
    unit, link = submitted
    original = unit["body"]["nameplate_photo_key"]
    assert unit["path"] == "/v1/assets" and original and link["body"]["asset_id"] == unit["body"]["id"]
    expire_uploaded_photo(page, original)
    with page.expect_response(sync_reply, timeout=WAIT) as refused:
        held.continue_()
    results = sync_results(refused.value)
    assert [(r["status"], r["problem"]["code"]) for r in results] == [
        (404, "upload_not_found"), (424, "dependency_failed")
    ]
    primary = page.get_by_test_id("job-primary")
    expect(primary).to_contain_text("Review nameplate photo", timeout=WAIT)
    expect(primary).to_be_in_viewport(ratio=0.99)
    shot(page, "06f-review-upload")
    primary.click()
    card = page.get_by_test_id("attention-" + unit["id"])
    expect(card).to_contain_text("Try again to send the file from this phone.", timeout=WAIT)
    expect(card).to_contain_text(unit["body"]["serial"])
    expect(card).not_to_contain_text(original)
    expect(page.get_by_test_id("attention-" + link["id"]).get_by_test_id("attention-retry")).to_have_count(0)
    shot(page, "06g-expired-nameplate")
    preview = card.get_by_role("button", name="Enlarge nameplate photo", exact=True)
    expect(preview).to_be_visible(timeout=WAIT)
    expect(card.get_by_test_id("attention-retry")).to_be_in_viewport(ratio=0.99)
    expect(card.get_by_test_id("attention-discard")).to_contain_text("Discard unit and link")
    page.context.set_offline(True)
    expect(card.get_by_test_id("attention-retry")).to_be_disabled(timeout=WAIT)
    preview.click(timeout=WAIT)
    enlarged = page.get_by_role("img", name="Nameplate photo", exact=True)
    expect(enlarged).to_be_visible(timeout=WAIT)
    assert enlarged.evaluate("async img => {await img.decode(); return img.naturalWidth > 0}")
    page.get_by_role("button", name="Zoom in", exact=True).click()
    shot(page, "06h-saved-nameplate")
    page.get_by_role("button", name="Close photo", exact=True).click()
    expect(card).to_contain_text(unit["body"]["serial"])
    page.context.set_offline(False)
    expect(card.get_by_test_id("attention-retry")).to_be_enabled(timeout=WAIT)
    with page.expect_response(sync_reply, timeout=WAIT) as replay:
        card.get_by_test_id("attention-retry").click(timeout=WAIT)
    recovered = sync_results(replay.value)
    repeated = replay.value.request.post_data_json["mutations"]
    replacement = repeated[0]["body"]["nameplate_photo_key"]
    assert replacement and replacement != original
    unit["body"]["nameplate_photo_key"] = replacement
    assert repeated == submitted, "Only the expired photo key may change on retry"
    assert [r["status"] for r in recovered] == [201, 200]
    expect(page.get_by_text("Nothing to review", exact=True)).to_be_visible(timeout=WAIT)
    page.go_back()


def review_duplicate_unit(page, context):
    step("recover a held manual report when another device registers the same serial")
    page.goto(base + "/")
    token = page.evaluate("localStorage.getItem('dd.token')")
    page.get_by_test_id("new-job").click(timeout=WAIT)
    page.get_by_test_id("choose-site").click()
    page.get_by_test_id("new-site").click()
    page.get_by_test_id("site-name").fill("Bay Office")
    page.get_by_test_id("site-address").fill("2 Bay Drive")
    page.get_by_test_id("add-site").click()
    page.get_by_test_id("reported-fault").fill("Poor airflow in office")
    # Exercise a refused batch even on a slow runner with ample quota.
    sync_url = base + "/v1/sync"
    page.route(sync_url, lambda route: route.fulfill(
        status=429, headers={"Retry-After": "1"}, json={"code": "rate_limited"},
    ), times=1)
    with page.expect_response(sync_reply, timeout=WAIT) as created:
        with page.expect_response(sync_url, timeout=WAIT) as limited:
            page.get_by_test_id("create-job").click()
    assert limited.value.status == 429
    assert created.value.request.post_data_json == limited.value.request.post_data_json
    assert sync_results(created.value)[0]["status"] == 201
    primary = page.get_by_test_id("job-primary")
    expect(primary).to_be_visible(timeout=WAIT)
    job_id = page.url.split("/job/")[-1].split("?")[0]
    path = "/v1/jobs/" + job_id
    context.set_offline(True)
    page.get_by_role("button", name="Enter details manually").click()
    expect(page.get_by_test_id("site-chosen")).to_contain_text("Bay Office", timeout=WAIT)
    serial = "SYNTHETIC-Ac23"
    page.get_by_test_id("make").fill("Aurora")
    page.get_by_test_id("model").fill("AR-48TC")
    page.get_by_test_id("serial").fill(serial)
    page.get_by_test_id("save-unit").click()
    page.get_by_test_id("close-without-session").click(timeout=WAIT)
    cause = page.get_by_test_id("fix-root-cause")
    action = page.get_by_test_id("fix-action")
    cause.fill("Split mount on office fan")
    action.fill("Changed mount and tightened cover")
    page.get_by_test_id("service-restored").click()
    page.get_by_test_id("fix-verification").fill("Fan ran quietly")
    page.get_by_role("button", name="Parts", exact=True).click()
    page.get_by_test_id("add-part").click()
    page.get_by_label("Part number", exact=True).fill("M-APP-12")
    page.get_by_label("Qty", exact=True).fill("2")
    page.get_by_role("button", name="Refrigerant", exact=True).click()
    page.get_by_role("button", name="Add refrigerant", exact=True).click()
    page.get_by_label("Type", exact=True).fill("R-410A")
    page.get_by_label("Charged (lb)", exact=True).fill("0,25")
    page.get_by_test_id("submit-fix").click()
    expect(page.get_by_test_id("fix-done")).to_contain_text("Saved on this phone", timeout=WAIT)
    page.get_by_test_id("back-to-jobs").click()
    profile = page.get_by_role("tab", name="Profile")
    expect(profile).to_be_visible(timeout=WAIT)

    _, site = api("POST", "/v1/sites", token, {
        "id": "01999724-7596-7707-8a20-fd53f31d5855", "name": "Lake Clinic", "address": "13 Lake Drive",
    })
    _, unit = api("POST", "/v1/assets", token, {
        "id": "01999724-7596-7707-8a20-fd53f31d5856", "site_id": site["id"], "manufacturer_text": "AURORA",
        "model_text": "AR-45", "serial": serial, "voltage": "208 V",
    })
    with page.expect_response(sync_reply, timeout=WAIT) as replay:
        context.set_offline(False)
    results = sync_results(replay.value)
    assert [result["status"] for result in results] == [201, 409, 424, 424]
    assert results[1]["problem"]["current"]["id"] == unit["id"]
    profile.click()
    page.get_by_test_id("needs-attention").click(timeout=WAIT)
    card = page.get_by_test_id("attention-" + results[1]["id"])
    expect(card).to_contain_text("serial number is already on file", timeout=WAIT)
    expect(page.get_by_test_id("attention-retry")).to_have_count(0)
    expect(page.get_by_test_id("attention-" + results[2]["id"])).to_contain_text(serial)
    card.get_by_test_id("attention-details").click()
    expect(card).not_to_contain_text(re.compile("Manufacturer text|Site version|Has manuals|_id|" + unit["id"]))
    card.get_by_text("Lake Clinic", exact=True).scroll_into_view_if_needed()
    shot(page, "20fd-duplicate-unit")
    audit(page, "compare a duplicate unit")
    card.get_by_role("button", name="View job").click()
    expect(page).to_have_url(base + "/job/" + job_id, timeout=WAIT)
    expect(primary).to_contain_text("Review matching unit", timeout=WAIT)
    primary.click()
    use = page.get_by_test_id("confirm-matching-unit")
    expect(use).to_contain_text("Use unit and keep draft", timeout=WAIT)
    expect(page.get_by_text(re.compile("model you entered is AR-48TC.*AR-45"))).to_be_visible()
    expect(page.get_by_text(re.compile("instead of Bay Office"))).to_be_visible()
    shot(page, "20fe-review-unit")
    use.scroll_into_view_if_needed()
    expect(page.get_by_text("Changed mount and tightened cover", exact=True)).to_be_visible()
    shot(page, "20ff-held-repair")
    audit(page, "review unit and held repair")
    page.get_by_role("button", name="Keep for review", exact=True).click()
    expect(use).to_have_count(0)
    _, job = api("GET", path, token)
    assert not job.get("asset_id")
    context.set_offline(True)
    primary.click()
    expect(page.get_by_text(re.compile("Reconnect to check the job"))).to_be_visible(timeout=WAIT)
    expect(use).to_have_count(0)
    context.set_offline(False)
    expect(use).to_be_visible(timeout=WAIT)
    with page.expect_response(sync_reply, timeout=WAIT) as selection:
        use.click()
    changes = selection.value.request.post_data_json["mutations"]
    assert len(changes) == 1 and changes[0]["path"] == path and changes[0]["body"] == {"asset_id": unit["id"]}
    assert sync_results(selection.value)[0]["status"] == 200
    _, job = api("GET", path, token)
    assert job["asset_id"] == unit["id"] and job["status"] == "open" and not job.get("fix_record_id")
    expect(primary).to_contain_text("Resume repair draft", timeout=WAIT)
    page.reload()
    expect(primary).to_contain_text("Resume repair draft", timeout=WAIT)
    primary.click()
    expect(cause).to_have_value("Split mount on office fan", timeout=WAIT)
    expect(action).to_have_value("Changed mount and tightened cover")
    expect(page.get_by_test_id("service-restored")).not_to_be_checked()
    page.get_by_test_id("service-restored").click()
    expect(page.get_by_test_id("fix-verification")).to_have_value("Fan ran quietly")
    page.get_by_test_id("submit-fix").click()
    expect(page.get_by_test_id("fix-done")).to_contain_text("Job closed", timeout=WAIT)
    _, job = api("GET", path, token)
    assert job["status"] == "closed" and len(job["fix_record_ids"]) == 1
    _, fix = api("GET", "/v1/fix-records/" + job["fix_record_id"], token)
    assert fix["asset_id"] == unit["id"] and fix["action"] == "Changed mount and tightened cover"
    assert fix["parts_used"][0]["part_number"] == "M-APP-12" and fix["parts_used"][0]["quantity"] == 2
    assert fix["refrigerant"] == [{"refrigerant": "R-410A", "recovered_lb": 0, "charged_lb": 0.25}]


def review_existing_diagnosis(page, context, token):
    step("keep a second phone’s issue without answering a check or repeating an upload")
    job_id = "01999724-7596-7707-8a20-fd53f31d57f4"
    visit = "01999724-7596-7707-8a20-fd53f31d57f5"
    issue = "The outdoor unit clicks late in the day"
    original = "Not cooling today"
    api("POST", "/v1/jobs", token, {
        "id": job_id, "asset_id": day["asset"], "reported_fault": "Warm air",
    })
    page.goto(f"{base}/job/{job_id}/start")
    page.get_by_test_id("symptom").fill(issue)
    for _ in range(2):
        page.get_by_role("button", name="Add photo", exact=True).click()
        capture_visit_photo(page)
    api("POST", "/v1/sessions", token, {
        "id": visit, "job_id": job_id, "expected_asset_id": day["asset"],
        "symptom": original, "source": "typed",
    })
    with page.expect_request(base + "/v1/sessions", timeout=WAIT) as proposed:
        page.get_by_test_id("start-session").click()
    keys = proposed.value.post_data_json["photo_keys"]
    expect(page.get_by_text(original, exact=True)).to_be_visible(timeout=WAIT)
    expect(page.get_by_text(issue, exact=True)).to_be_visible(timeout=WAIT)
    add = page.get_by_role("button", name="Add to visit log", exact=True)
    expect(add).to_be_in_viewport(ratio=0.99)
    shot(page, "26da-review-issue")
    audit(page, "second issue")
    page.get_by_role("button", name="Open without adding", exact=True).click()
    page.get_by_role("button", name="Back to review", exact=True).click()
    context.set_offline(True)
    page.get_by_role("button", name="View fault photo 1 of 2", exact=True).click()
    expect(page.get_by_role("img", name="Fault photo 1 of 2", exact=True)).to_be_visible(timeout=WAIT)
    page.get_by_role("button", name="Next photo", exact=True).click()
    expect(page.get_by_role("img", name="Fault photo 2 of 2", exact=True)).to_be_visible(timeout=WAIT)
    page.get_by_role("button", name="Close photo", exact=True).click()
    expect(page.get_by_role("button", name=re.compile("^Remove photo"))).to_have_count(0)
    add.click()
    expect(page.get_by_test_id("session-history")).to_be_visible(timeout=WAIT)
    page.get_by_test_id("session-history").click()
    log = page.get_by_test_id("visit-notes")
    expect(log).to_contain_text(issue, timeout=WAIT)
    expect(log).to_contain_text("Saved on this phone")
    previous = page.get_by_role("button", name="Previous photo", exact=True)
    following = page.get_by_role("button", name="Next photo", exact=True)
    first = log.get_by_role("button", name="View visit photo 1 of 2", exact=True)
    second = log.get_by_role("button", name="View visit photo 2 of 2", exact=True)
    expect(first).to_be_enabled()
    expect(second).to_be_enabled()
    second.click()
    expect(page.get_by_role("img", name="Visit photo 2 of 2", exact=True)).to_be_visible(timeout=WAIT)
    expect(following).to_be_disabled()
    previous.click()
    expect(page.get_by_role("img", name="Visit photo 1 of 2", exact=True)).to_be_visible(timeout=WAIT)
    expect(previous).to_be_disabled()
    page.get_by_role("button", name="Close photo", exact=True).click()
    expect(second).to_be_in_viewport()
    page.get_by_role("button", name="Close sheet", exact=True).click()
    with page.expect_response(sync_reply, timeout=WAIT):
        context.set_offline(False)
    _, saved = api("GET", "/v1/sessions/" + visit, token)
    assert saved["job_id"] == job_id
    events = saved["events"]
    assert [e["payload"]["text"] for e in events if e["kind"] == "symptom"] == [original]
    assert [e["payload"]["text"] for e in events if e["kind"] == "note"] == [issue]
    photos = [e for e in events if e["kind"] == "photo"]
    assert len(photos) == 2 and [p["payload"]["key"] for p in photos] == keys
    assert all(not p["payload"].get("for_card_seq") for p in photos)
    expect(page.get_by_test_id("step-title")).to_contain_text("Measure the fan side", timeout=WAIT)
    page.get_by_test_id("session-history").click()
    expect(log).not_to_contain_text("Saved on this phone", timeout=WAIT)
    for photo, button in zip(photos, (first, following), strict=True):
        url = f"{base}/v1/sessions/{visit}/events/{photo['id']}/photos/1"
        open_private_photo(page, button, re.compile(re.escape(url)))
        expect(page.get_by_role("button", name="Fit photo", exact=True)).to_be_visible(timeout=WAIT)
    expect(following).to_be_disabled()
    page.get_by_role("button", name="Close photo", exact=True).click()
    expect(first).to_be_in_viewport()
    page.get_by_role("button", name="Close sheet", exact=True).click()


def review_reopened_report(page, context, dispatcher):
    step("keep an earlier report from closing the next visit on the same unit")
    token = page.evaluate("localStorage.getItem('dd.token')")
    job_id = "01999724-7596-7707-8a20-fd53f31d57e5"
    path = f"/v1/jobs/{job_id}"
    api("POST", "/v1/jobs", token, {"id": job_id, "asset_id": day["asset"], "reported_fault": "Lobby fan rattles"})
    page.goto(f"{base}/job/{job_id}/close")
    expect(page.get_by_test_id("fix-action")).to_be_visible(timeout=WAIT)
    context.set_offline(True)
    page.get_by_test_id("fix-root-cause").fill("Mounts loose")
    page.get_by_test_id("fix-action").fill("Replaced front mount")
    page.get_by_test_id("service-restored").click()
    page.get_by_test_id("fix-verification").fill("No rattle on restart")
    expect(page.get_by_test_id("submit-fix")).to_contain_text("Save report offline", timeout=WAIT)
    page.get_by_test_id("submit-fix").click()
    receipt = page.get_by_test_id("fix-done")
    expect(receipt).to_contain_text("Saved on this phone", timeout=WAIT)
    first_id = "01999724-7596-7707-8a20-fd53f31d57e6"
    api("POST", path + "/close", token, {
        "expected_fix_count": 0, "expected_asset_id": day["asset"],
        "fix_record": {"id": first_id, "root_cause": "Rattling cover", "action": "Secured cover",
                       "accepted_brain_conclusion": False},
    })
    _, closed = api("GET", path, token)
    api("POST", path + "/reopen", dispatcher, {"reason": "Rattle persists"}, {"If-Match": f'"{closed["version"]}"'})
    context.set_offline(False)
    expect(receipt).to_contain_text("Report needs review", timeout=WAIT)
    _, reopened = api("GET", path, token)
    expect(receipt).to_contain_text("This job was reopened", timeout=WAIT)
    shot(page, "20fa-reopened")
    assert reopened["status"] == "in_progress" and reopened["fix_record_ids"] == [first_id]
    page.get_by_role("button", name="Review unsent report", exact=True).click()
    expect(page.get_by_text("Replaced front mount", exact=True)).to_be_visible(timeout=WAIT)
    expect(page.get_by_test_id("attention-retry")).to_have_count(0)
    expect(page.get_by_role("button", name="View job", exact=True)).to_be_visible()
    expect(page.get_by_text("Confirmed report", exact=True)).to_be_visible()
    page.get_by_role("button", name="Copy report", exact=True).click()
    expect(page.get_by_text("Report copied", exact=True)).to_be_visible(timeout=WAIT)
    copied = page.evaluate("navigator.clipboard.readText()")
    assert "Replaced front mount" in copied and "Secured cover" not in copied and "expected_fix_count" not in copied
    confirmed = page.get_by_text("Secured cover", exact=True)
    expect(confirmed).to_be_visible()
    confirmed.scroll_into_view_if_needed()
    shot(page, "20fb-previous-work")
    audit(page, "waiting and confirmed repairs")
    page.get_by_test_id("attention-discard").click()
    page.get_by_test_id("confirm-discard").click()
    expect(page.get_by_text("Nothing to review")).to_be_visible(timeout=WAIT)
    page.goto(f"{base}/job/{job_id}")
    previous = page.get_by_role("button", name=re.compile("^Earlier repair report,"))
    previous.click(timeout=WAIT)
    expect(page.get_by_text("Earlier visit", exact=True)).to_be_visible(timeout=WAIT)
    expect(page.get_by_text("Secured cover", exact=True)).to_be_visible()
    expect(page.get_by_role("button", name="Copy customer update", exact=True)).to_have_count(0)
    page.get_by_role("button", name="Back to job", exact=True).click()
    page.get_by_role("button", name="Close without diagnosis", exact=True).click()
    expect(page.get_by_test_id("fix-action")).to_have_value("", timeout=WAIT)
    page.get_by_test_id("fix-root-cause").fill("Loose mount")
    page.get_by_test_id("fix-action").fill("Secured bracket on return visit")
    page.get_by_test_id("service-unverified").click()
    page.get_by_test_id("submit-fix").click()
    expect(page.get_by_test_id("fix-verification")).to_be_focused()
    page.get_by_test_id("fix-verification").fill("Site shut before restart")
    page.get_by_test_id("submit-fix").click()
    expect(receipt).to_contain_text("Job closed", timeout=WAIT)
    _, final = api("GET", path, token)
    assert final["status"] == "closed" and len(final["fix_record_ids"]) == 2 and final["fix_record_ids"][1] == first_id
    page.get_by_role("button", name="Copy customer update", exact=True).click()
    expect(page.get_by_text("Customer update copied", exact=True)).to_be_visible(timeout=WAIT)
    update = page.evaluate("navigator.clipboard.readText()")
    assert "unable to verify service" in update and "Secured bracket on return visit" in update
    assert "Site shut" not in update and "working when we checked" not in update
    shot(page, "20fc-return-visit")
    page.get_by_role("button", name="View fix record", exact=True).click()
    expect(previous).to_contain_text("Report 1 of 2", timeout=WAIT)
    previous.scroll_into_view_if_needed()
    shot(page, "20fc-earlier-link")
    previous.click()
    expect(page).to_have_url(re.compile(f"/fix/{first_id}([?]|$)"))
    expect(page.get_by_text("Earlier visit", exact=True)).to_be_visible(timeout=WAIT)
    office = page.get_by_role("button", name="Copy office notes", exact=True)
    expect(office).to_be_enabled()
    expect(page.get_by_text("Secured cover", exact=True)).to_be_visible()
    expect(page.get_by_role("button", name="Copy customer update", exact=True)).to_have_count(0)
    assert page.evaluate("navigator.clipboard.readText()") == update
    shot(page, "20fc-prior-visit")
    page.get_by_role("button", name="Back to report", exact=True).click()
    expect(page.get_by_text("Secured bracket on return visit", exact=True).filter(visible=True)).to_be_visible()
    context.set_offline(True)
    previous.click(timeout=WAIT)
    expect(page.get_by_text("Secured cover", exact=True)).to_be_visible(timeout=WAIT)
    expect(page.get_by_text("Earlier visit", exact=True)).to_be_visible()
    expect(page.get_by_role("button", name="Copy customer update", exact=True)).to_have_count(0)
    shot(page, "20fc-offline-prior")
    refused = f"{base}/v1/fix-records/{first_id}"
    page.route(refused, lambda route: route.fulfill(status=403, json={"code": "forbidden"}))
    context.set_offline(False)
    expect(page.get_by_test_id("record-unavailable")).to_be_visible(timeout=WAIT)
    expect(page.get_by_text("Secured cover", exact=True)).to_have_count(0)
    expect(office).to_have_count(0)
    page.unroute(refused)
    shot(page, "20fc-prior-withdrawn")
    expect(page.get_by_text("AR-48TC", exact=True).filter(visible=True)).to_have_count(0)
    context.set_offline(True)
    page.go_back()
    reconnect = page.get_by_text("Reconnect to open this report", exact=True).filter(visible=True)
    expect(reconnect).to_be_visible(timeout=WAIT)
    expect(previous).to_have_count(0)
    context.set_offline(False)
    page.goto(f"{base}/fix/{first_id}?earlierJob={job_id}&earlierUnit={job_id}")
    expect(page.get_by_test_id("record-unavailable")).to_contain_text("does not match the selected job and unit", timeout=WAIT)
    expect(office).to_have_count(0)
    expect(page.get_by_text("Secured cover", exact=True)).to_have_count(0)


def review_immediate_refusal(page, token, job, replacement):
    step("keep an immediately refused report and review the original repair")
    path = "/v1/jobs/" + job["id"]
    page.goto(base + "/job/" + job["id"] + "/close")
    expect(page.get_by_text("S/N AC2291047", exact=True)).to_be_visible(timeout=WAIT)
    page.get_by_test_id("fix-root-cause").fill("Loose mount")
    page.get_by_test_id("fix-action").fill("Secured bracket")
    page.get_by_test_id("service-restored").click()
    page.get_by_test_id("fix-verification").fill("No vibration")
    api("PATCH", path, token, {"asset_id": replacement}, {"If-Match": f'"{job["version"]}"'})
    with page.expect_response(sync_reply, timeout=WAIT) as sent:
        page.get_by_test_id("submit-fix").click()
    assert [r["status"] for r in sync_results(sent.value)] == [409]
    receipt = page.get_by_test_id("fix-done")
    expect(receipt).to_contain_text("Report needs review", timeout=WAIT)
    expect(receipt).to_contain_text("S/N AC2291047")
    expect(receipt).to_contain_text("Secured bracket")
    expect(page.get_by_test_id("copy-fsm")).to_have_count(0)
    shot(page, "20ea-refused-now")
    audit(page, "immediately refused report")
    page.get_by_role("button", name="Review unsent report", exact=True).click()
    expect(page.get_by_text("Secured bracket", exact=True)).to_be_visible(timeout=WAIT)
    page.get_by_test_id("attention-discard").click()
    page.get_by_test_id("confirm-discard").click()
    expect(page.get_by_text("Nothing to review")).to_be_visible(timeout=WAIT)
    _, changed = api("GET", path, token)
    assert changed["status"] == "open" and changed["asset_id"] == replacement and not changed.get("fix_record_id")
    api("PATCH", path, token, {"asset_id": job["asset_id"]}, {"If-Match": f'"{changed["version"]}"'})
    return api("GET", path, token)[1]


def review_refused_report(page, context, replacement):
    step("confirm a matching unit without creating another unit or site")
    token = page.evaluate("localStorage.getItem('dd.token')")
    job_id = "01999724-7596-7707-8a20-fd53f31d5841"
    api("POST", "/v1/jobs", token, {"id": job_id, "reported_fault": "Airflow at reception"})
    job_path = f"/v1/jobs/{job_id}"
    writes = []

    def capture_setup(req):
        if req.method == "POST" and req.url in (base + "/v1/assets", base + "/v1/sites"):
            writes.append(req.url)

    page.on("request", capture_setup)
    page.goto(f"{base}/job/{job_id}")
    page.get_by_role("button", name="Enter details manually").click(timeout=WAIT)
    page.get_by_test_id("make").fill("Aurora Comfort")
    page.get_by_test_id("serial").fill("AC2291047")
    page.get_by_role("button", name="Review matching unit").click(timeout=WAIT)
    _, before = api("GET", job_path, token)
    assert not before.get("asset_id")
    page.get_by_test_id("use-existing").click()
    expect(page.get_by_test_id("job-primary")).to_contain_text("Start diagnosis", timeout=WAIT)
    page.remove_listener("request", capture_setup)
    _, job = api("GET", job_path, token)
    assert job["asset_id"] == day["asset"] and not writes, (job, writes)

    job = review_immediate_refusal(page, token, job, replacement)

    step("recover a refused offline report on the job where the equipment changed")
    page.goto(f"{base}/job/{job_id}/close")
    expect(page.get_by_test_id("fix-action")).to_be_visible(timeout=WAIT)
    expect(page.get_by_text("S/N AC2291047", exact=True)).to_be_visible(timeout=WAIT)
    page.get_by_role("button", name="Keep job open").click()
    expect(page.get_by_role("button", name="Close without diagnosis", exact=True)).to_be_visible(timeout=WAIT)
    step("carry the corrected symptom from diagnosis to an existing offline repair")
    page.get_by_test_id("job-primary").click()
    symptom = page.get_by_test_id("symptom")
    expect(symptom).to_have_value("Airflow at reception", timeout=WAIT)
    symptom.fill("Airflow weak at reception")
    context.set_offline(True)
    manual = page.get_by_role("button", name="Close without diagnosis", exact=True)
    manual.click()
    draft = page.get_by_test_id("fix-symptom")
    expect(draft).to_have_value("Airflow weak at reception", timeout=WAIT)
    expect(page.get_by_test_id("submit-fix")).to_contain_text("Save report offline", timeout=WAIT)
    expect(page.get_by_text("Save the report to send it when you reconnect.", exact=True)).to_be_visible()
    assert "Airflow" not in page.url
    page.get_by_test_id("fix-root-cause").fill("Loose grille")
    page.get_by_role("button", name="Keep job open").click()
    expect(symptom).to_be_visible(timeout=WAIT)
    expect(symptom).to_have_value("Airflow weak at reception")
    revised = "Airflow weak at the reception grille"
    symptom.fill(revised)
    manual.click()
    expect(page.get_by_role("button", name="Keep saved symptom")).to_be_visible()
    shot(page, "20eb-symptoms")
    page.get_by_role("button", name="Use latest symptom").click()
    expect(draft).to_have_value(revised)
    expect(page.get_by_test_id("fix-root-cause")).to_have_value("Loose grille")
    page.get_by_test_id("fix-action").fill("Secured reception air grille")
    page.get_by_test_id("service-restored").click()
    page.get_by_test_id("fix-verification").fill("Grille stayed in place")
    page.get_by_test_id("submit-fix").click()
    expect(page.get_by_test_id("fix-done")).to_contain_text("Saved on this phone", timeout=WAIT)
    expect(page.get_by_test_id("fix-done")).to_contain_text("S/N AC2291047")
    api("PATCH", job_path, token, {"asset_id": replacement}, {"If-Match": f'"{job["version"]}"'})
    context.set_offline(False)
    expect(page.get_by_test_id("fix-done")).to_contain_text("Report needs review", timeout=WAIT)
    expect(page.get_by_test_id("fix-done")).to_contain_text("S/N AC2291047")
    expect(page.get_by_role("button", name="Review unsent report", exact=True)).to_be_visible()
    page.get_by_test_id("back-to-jobs").click()
    expect(page.get_by_role("tab", name="Day")).to_be_visible(timeout=WAIT)
    row = page.get_by_test_id(f"job-{job_id}")
    expect(row).to_contain_text("Report needs review", timeout=WAIT)
    row.click()
    expect(page.get_by_role("button", name="Close without diagnosis", exact=True)).to_be_visible(timeout=WAIT)
    page.get_by_role("button", name=re.compile("^Review unsent report")).click()
    expect(page.get_by_text("Secured reception air grille", exact=True)).to_be_visible(timeout=WAIT)
    expect(page.get_by_test_id("attention-retry")).to_have_count(0)
    expect(page.get_by_text("Work completed", exact=True)).to_be_visible()
    page.get_by_role("button", name="Copy report", exact=True).click()
    expect(page.get_by_text("Report copied", exact=True)).to_be_visible(timeout=WAIT)
    copied = page.evaluate("navigator.clipboard.readText()")
    assert "Secured reception air grille" in copied and "Loose grille" in copied and revised in copied
    assert job_id not in copied and "brain" not in copied and "expected_asset_id" not in copied
    shot(page, "20f-refused-report")
    audit(page, "review unsent report")
    _, changed = api("GET", job_path, token)
    assert changed["status"] == "open" and changed["asset_id"] == replacement
    assert not changed.get("fix_record_id")
    page.get_by_test_id("attention-discard").click()
    page.get_by_test_id("confirm-discard").click()
    expect(page.get_by_text("Nothing to review")).to_be_visible(timeout=WAIT)
    page.go_back()
    expect(page.get_by_role("button", name="Start diagnosis", exact=True)).to_be_visible(timeout=WAIT)
    expect(page.get_by_role("button", name=re.compile("^Review unsent report"))).to_have_count(0)

    step("stay on the receipt while the reviewed repair reaches the server")
    page.get_by_role("button", name="Close without diagnosis", exact=True).click()
    expect(page.get_by_test_id("fix-action")).to_be_visible(timeout=WAIT)
    context.set_offline(True)
    expect(page.get_by_test_id("submit-fix")).to_contain_text("Save report offline", timeout=WAIT)
    expect(page.get_by_text("Save the report to send it when you reconnect.", exact=True)).to_be_visible()
    page.get_by_test_id("fix-root-cause").fill("Clogged inlet")
    page.get_by_test_id("fix-action").fill("Cleaned the inlet")
    page.get_by_test_id("service-restored").click()
    page.get_by_test_id("fix-verification").fill("Airflow restored")
    page.get_by_test_id("submit-fix").click()
    receipt = page.get_by_test_id("fix-done")
    expect(receipt).to_contain_text("Saved on this phone", timeout=WAIT)
    offline_copy = page.get_by_test_id("fsm-summary").inner_text()
    context.set_offline(False)
    expect(receipt).to_contain_text("Job closed", timeout=WAIT)
    expect(receipt).to_contain_text("Cleaned the inlet")
    _, closed = api("GET", job_path, token)
    assert closed["status"] == "closed" and len(closed["fix_record_ids"]) == 1
    _, repair = api("GET", "/v1/fix-records/" + closed["fix_record_id"], token)
    assert repair["asset_id"] == replacement and repair["action"] == "Cleaned the inlet"
    assert offline_copy == repair["fsm_summary"], (offline_copy, repair["fsm_summary"])
    expect(page.get_by_test_id("fsm-summary")).to_have_text(repair["fsm_summary"])
    page.get_by_test_id("back-to-jobs").click()
    expect(page.get_by_role("tab", name="Day")).to_be_visible(timeout=WAIT)


def review_devices(page, context):
    step("spot a new device, cancel, then verify sign-out even after losing the reply")
    token = page.evaluate("localStorage.getItem('dd.token')")
    devices = page.get_by_role("button", name="Signed-in devices")
    current = page.get_by_text("This phone", exact=True)
    devices.click()
    expect(current).to_be_visible(timeout=WAIT)
    page.get_by_role("button", name="Done", exact=True).click()
    expect(current).to_have_count(0)

    email = day["tech_email"]
    headers = {"Authorization": "", "User-Agent": "okhttp/4.9.2 (Android)"}
    def sign_in_phone():
        api("POST", "/v1/auth/email/start", "", {"email": email}, headers)
        _, mobile = api("POST", "/v1/auth/email/verify", "", {
            "email": email, "code": sign_in_code(email), "client": "mobile",
        }, headers)
        return mobile

    earlier = sign_in_phone()
    phone = sign_in_phone()
    _, sessions = api("GET", "/v1/auth/sessions", phone["token"])
    device_id = next(session["id"] for session in sessions["items"] if session["current"])
    devices.click()
    expect(current).to_be_visible(timeout=WAIT)
    others = page.get_by_role("button", name=re.compile("Android phone"))
    expect(others).to_have_count(2, timeout=6000)
    labels = [row.get_attribute("aria-label") for row in others.all()]
    assert len(set(labels)) == 2, "matching phones need different accessible names"
    other = others.first
    selected = next(line for line in other.inner_text().splitlines() if line.startswith("Signed in "))
    assert selected in labels[0] and selected not in labels[1]
    shot(page, "26b-devices")
    other.click()
    page.get_by_role("button", name="Keep signed in").click()
    api("GET", "/v1/me", phone["token"])
    other.click()
    confirm = page.get_by_role("button", name="Sign it out")
    context.set_offline(True)
    expect(confirm).to_be_disabled()
    expect(page.get_by_text(selected, exact=True)).to_be_visible()
    shot(page, "26c-confirm-device")
    audit(page, "offline sign-out confirmation")
    context.set_offline(False)

    device_url = base + "/v1/auth/sessions/" + device_id
    attempts = []

    def drop_reply(route):
        if not attempts:
            attempts.append(429)
            route.fulfill(status=429, headers={"Retry-After": "2"}, json={"code": "rate_limited"})
            return
        reply = route.fetch()
        attempts.append(reply.status)
        if reply.status != 204:
            route.fulfill(response=reply)
            return
        # The first read to reconcile the lost acknowledgement is throttled.
        page.route(base + "/v1/auth/sessions", lambda read: read.fulfill(
            status=429, headers={"Retry-After": "1"}, json={"code": "rate_limited"},
        ), times=1)
        route.abort("connectionreset")

    page.route(device_url, drop_reply)
    try:
        # The real server can also refuse a burst of requests. Only an
        # explicit tap after its wait can remove the other device.
        for tap in range(1, 6):
            with page.expect_request(device_url) as deletion:
                confirm.click()
            reply = deletion.value.response()
            if reply is None:
                assert attempts[-1] == 204, attempts
                break
            assert reply.status == 429 and reply.headers.get("retry-after") in {"1", "2"}, attempts
            expect(page.get_by_role("button", name=re.compile("^Try again in "))).to_be_disabled(timeout=3000)
            expect(page.get_by_role("button", name="Keep signed in")).to_be_enabled()
            if tap == 1:
                shot(page, "26d-device-rate-limit")
                audit(page, "device sign-out paused")
                api("GET", "/v1/me", phone["token"])
            expect(confirm).to_be_enabled(timeout=5000)
            assert len(attempts) == tap, "the phone retried a device sign-out without confirmation"
        else:
            raise AssertionError(f"device removal did not recover after rate limit {attempts}")
        expect(current).to_be_visible(timeout=WAIT)
        assert attempts.count(204) == 1 and len(attempts) == tap, attempts
    finally:
        page.unroute(device_url, drop_reply)
    expect(others).to_have_count(1)
    api("GET", "/v1/me", earlier["token"])
    try:
        api("GET", "/v1/me", phone["token"])
    except urllib.error.HTTPError as error:
        assert error.code == 401
    else:
        raise AssertionError("other device stayed signed in")
    api("GET", "/v1/me", token)
    page.get_by_role("button", name="Done", exact=True).click()
    # Finish the history change before the next check restarts the app.
    expect(current).to_have_count(0)
    expect(page.get_by_test_id("sign-out")).to_be_visible(timeout=WAIT)


def add_observations(page, context):
    step("make two fresh notes and give feedback offline without replacing the step")
    context.set_offline(True)
    notes = ["Access from the yard", "Spare key with reception"]
    for index, text in enumerate(notes):
        if index == 0:
            page.get_by_test_id("tool-note").click()
        else:
            page.get_by_test_id("session-menu").click()
            page.get_by_test_id("menu-note").click()
        entry = page.get_by_test_id("note-input")
        expect(entry).to_be_focused()
        expect(entry).to_have_value("")
        expect(page.get_by_test_id("note-submit")).to_be_disabled()
        entry.fill(text)
        page.get_by_test_id("note-submit").click()
        expect(entry).to_have_count(0)
        expect(page.get_by_text("Note saved on this phone")).to_be_visible()
    page.get_by_test_id("session-menu").click()
    page.get_by_test_id("menu-feedback").click()
    send = page.get_by_test_id("feedback-submit")
    expect(send).to_be_disabled()
    page.get_by_test_id("feedback-inaccurate_citation").click()
    expect(page.get_by_test_id("feedback-inaccurate_citation")).to_be_checked()
    alternative = page.get_by_role("switch", name="Suggest a different step")
    alternative.click()
    page.get_by_label("Tell us more", exact=True).fill("The page covers another part")
    audit(page, "step feedback")
    send.click()
    expect(page.get_by_text("Feedback saved on this phone")).to_be_visible()
    page.get_by_test_id("session-menu").click()
    page.get_by_test_id("menu-feedback").click()
    expect(alternative).to_be_checked()
    expect(send).to_be_disabled()
    page.get_by_test_id("feedback").get_by_role("button", name="Close sheet", exact=True).click()
    expect(send).to_have_count(0)
    page.get_by_test_id("session-history").click()
    log = page.get_by_test_id("visit-notes")
    for text in notes:
        expect(log.get_by_text(text, exact=True)).to_be_visible()
    expect(log).to_contain_text("Saved on this phone")
    expect(log).to_contain_text("The page covers another part")
    history = page.get_by_test_id("step-history")
    expect(history).to_contain_text("3.1 µF")
    expect(history).to_contain_text("Previously 4.1 µF")
    title = history.get_by_text(re.compile("Measure the fan side"))
    assert title.evaluate("el => el.scrollHeight <= el.clientHeight + 1")
    shot(page, "13a-notes")
    audit(page, "offline visit log")
    page.get_by_role("button", name="Close sheet", exact=True).click()
    expect(log).to_have_count(0)
    context.set_offline(False)
    return notes


def resume_live_day(page, session_url):
    # Return the snapshot just before the first card. Day must recover the
    # actual stored card from the session stream, without a second tap.
    session_id = session_url.split("/session/")[1].split("?")[0]
    path = base + "/v1/sessions/" + session_id

    def before_card(route):
        result = route.fetch()
        data = result.json()
        assert data["events"][0]["kind"] == "symptom"
        data["events"] = data["events"][:1]
        route.fulfill(response=result, json=data)

    pending = []
    page.route(path, lambda route: pending.append(route), times=1)
    with page.expect_request(path, timeout=WAIT):
        page.goto(base + "/")
    # Back can briefly leave both the visit header and the Day card mounted.
    # Only the saved status on this work order tells us whether Day recovered.
    card = page.get_by_test_id(f"job-{day['diagnose_job']}")
    saved = card.get_by_text("Saved visit", exact=True)
    expect(page.get_by_test_id("visit-preview")).to_contain_text("Measure the fan side", timeout=3500)
    shot(page, "10a-checking-visit")
    expect(saved).to_be_visible()
    expect(page.get_by_text("Synced", exact=True)).to_have_count(0)
    expect(page.get_by_test_id("safety")).to_be_visible()
    page.get_by_test_id(f"resume-{day['diagnose_job']}").click()
    expect(page.get_by_test_id("step-title")).to_contain_text("Measure the fan side", timeout=WAIT)
    expect(page.get_by_test_id("visit-connection")).to_contain_text("Saved visit")
    expect(page.get_by_text("Safety first", exact=True).filter(visible=True)).to_be_in_viewport()
    shot(page, "10a-opening-visit")
    page.go_back()
    expect(saved).to_be_visible(timeout=WAIT)
    with page.expect_request(path + "/stream", timeout=WAIT) as stream:
        before_card(pending[0])
    assert stream.value.headers.get("last-event-id") == "1"
    expect(saved).to_have_count(0, timeout=WAIT)
    expect(card).to_be_visible(timeout=WAIT)


def open_slow_day(page):
    step("open a saved job before the workday and visit requests finish")
    job_id = day["diagnose_job"]
    row = page.get_by_test_id(f"job-{job_id}")
    expect(row).to_be_visible(timeout=WAIT)
    ready_y = row.bounding_box()["y"]
    lists = re.compile(r"/v1/jobs\?.*view=day")
    visit = base + "/v1/jobs/" + job_id
    pending = []
    page.route(lists, lambda route: pending.append(route))
    page.route(visit, lambda route: pending.append(route))
    with page.expect_request(lists, timeout=WAIT):
        page.goto(base + "/")
    expect(row).to_be_visible(timeout=3000)
    saved = page.get_by_text("Showing the saved list", exact=True)
    expect(saved).to_be_visible()
    shot(page, "03a-checking")
    assert abs(row.bounding_box()["y"] - ready_y) <= 1, "Day moved a job while checking the saved list"
    audit(page, "checking for newer jobs")
    with page.expect_request(visit, timeout=WAIT):
        row.click()
    copy = page.get_by_text(re.compile("^Showing the copy saved"))
    expect(copy).to_be_visible(timeout=3000)
    expect(page.get_by_test_id("job-primary")).to_be_visible()
    shot(page, "03b-opening")
    page.unroute(lists)
    page.unroute(visit)
    with page.expect_response(lambda res: res.url == visit and res.ok, timeout=WAIT):
        for route in pending:
            route.continue_()
    expect(copy).to_have_count(0, timeout=WAIT)
    page.go_back()
    expect(row).to_be_visible(timeout=WAIT)
    expect(saved).to_have_count(0, timeout=WAIT)
    step("keep the same Day job under a tap when coverage changes")
    offline = page.get_by_text("Offline", exact=True)
    before = row.bounding_box()["y"]
    page.context.set_offline(True)
    expect(offline).to_be_visible(timeout=WAIT)
    assert abs(row.bounding_box()["y"] - before) <= 1, "Losing coverage moved an unchanged job"
    # The compact phone scrolled past the header to open the third job.
    offline.scroll_into_view_if_needed()
    expect(offline).to_be_in_viewport()
    before = row.bounding_box()["y"]
    shot(page, "03c-radio-lost")
    audit(page, "Day without coverage")
    with page.expect_response(lambda res: lists.search(res.url) and res.ok, timeout=WAIT):
        page.context.set_offline(False)
    expect(offline).to_have_count(0, timeout=WAIT)
    expect(saved).to_have_count(0, timeout=WAIT)
    assert abs(row.bounding_box()["y"] - before) <= 1, "Restoring coverage moved an unchanged job"


def retire_with_unsent_work(page, context):
    step("restart a retired build with one unsent job and no connection to the API")
    api_routes = "**/v1/**"
    page.route(api_routes, lambda route: route.fulfill(status=426, json={"code": "upgrade_required"}))
    context.set_offline(False)
    update = page.get_by_text("Update required", exact=True)
    unsent = page.get_by_text("1 unsent change", exact=True)
    expect(update).to_be_visible(timeout=WAIT)
    expect(unsent).to_be_visible(timeout=WAIT)
    expect(page.get_by_text("Do not uninstall", exact=False)).to_be_visible()
    shot(page, "26b-update")
    audit(page, "retired build")
    page.unroute(api_routes)
    # Serve the local app bundle as a phone would. Only the API is offline.
    attempted = []

    def disconnected(route):
        attempted.append(route.request.url)
        route.abort("internetdisconnected")

    page.route(api_routes, disconnected)
    page.goto(base + "/")
    expect(update).to_be_visible(timeout=WAIT)
    page.goto(base + "/old/visit")
    expect(update).to_be_visible(timeout=WAIT)
    expect(unsent).to_be_visible(timeout=WAIT)
    expect(page.get_by_test_id("new-job")).to_have_count(0)
    assert base + "/v1/sync" not in attempted, "replayed work from a retired build"
    context.set_offline(True)
    page.unroute(api_routes)


def check_empty_day(page):
    step("find work when Mine is empty and the team workday cannot refresh")
    empty = page.get_by_test_id("jobs-empty")
    expect(empty).to_be_visible(timeout=WAIT)
    create = empty.get_by_role("button", name="Create a job")
    shot(page, "26d-empty-day")
    if page.viewport_size["height"] >= 568:
        expect(create).to_be_in_viewport(ratio=0.98)
    expect(page.get_by_test_id("finished-jobs")).to_be_visible()
    expect(page.get_by_test_id("find-job")).to_be_visible()
    audit(page, "empty Day")

    day_list = re.compile(r"/v1/jobs\?.*view=day")
    page.route(day_list, lambda route: route.fulfill(status=503, json={"code": "unavailable"}))
    page.get_by_test_id("assigned-anyone").click()
    expect(page.get_by_text("Could not load jobs", exact=True)).to_be_visible(timeout=WAIT)
    shot(page, "26d-unavailable-day")
    page.get_by_test_id("find-job").click(timeout=5000)
    expect(page.get_by_text("Search team jobs", exact=True)).to_be_visible()
    page.get_by_test_id("job-search").fill("AC2291047")
    expect(page.get_by_test_id(f"job-{day['diagnose_job']}")).to_be_visible(timeout=WAIT)
    page.unroute(day_list)
    page.go_back()
    page.get_by_test_id("assigned-me").click()
    expect(empty).to_be_visible(timeout=WAIT)


def check_unfinished_job(page, context):
    step("resume an unsubmitted site and issue after leaving the app, then start over")
    page.get_by_test_id("new-job").click()
    issue = page.get_by_test_id("reported-fault")
    expect(issue).to_have_value("", timeout=WAIT)
    offset = "el => {let y = 0; for (; el; el = el.offsetParent) y += el.offsetTop; return y;}"
    start = issue.evaluate(offset)
    context.set_offline(True)
    create = page.get_by_test_id("create-job")
    expect(create).to_have_text("Create job offline")
    if page.viewport_size["height"] >= 568:
        expect(issue).to_be_in_viewport(ratio=0.96, timeout=3000)
    shot(page, "03-blank-job-offline")
    assert issue.evaluate(offset) == start, "Losing signal moved the issue field"
    context.set_offline(False)
    expect(create).to_have_text("Create job")
    assert issue.evaluate(offset) == start, "Reconnecting moved the issue field"
    note = "Back door rattles after 6 pm. Ask for Kai."
    issue.fill(note)
    page.get_by_role("checkbox", name="Poor airflow").click()
    page.get_by_test_id("choose-site").click()
    page.get_by_test_id("new-site").click()
    page.get_by_test_id("site-name").fill("West End Laundry")
    page.get_by_test_id("site-address").fill("61 West Lane")
    page.get_by_test_id("add-site").click()
    expect(page.get_by_test_id("site-chosen")).to_contain_text("61 West Lane")
    context.set_offline(True)
    page.go_back()
    draft = page.get_by_test_id("resume-new-job")
    expect(draft).to_contain_text("West End Laundry", timeout=5000)
    context.set_offline(False)
    page.reload()
    expect(draft).to_be_visible(timeout=WAIT)
    shot(page, "03-unfinished-job")
    draft.click()
    expect(issue).to_have_value(note + "\nPoor airflow", timeout=WAIT)
    expect(page.get_by_test_id("site-chosen")).to_contain_text("61 West Lane")
    expect(page.get_by_role("checkbox", name="Poor airflow")).to_be_checked()
    shot(page, "03-continue-job")
    if page.viewport_size["height"] >= 568:
        expect(issue).to_be_in_viewport(ratio=0.96)
    audit(page, "resumed job form")
    context.set_offline(True)
    expect(page.get_by_test_id("create-job")).to_have_text("Create job offline", timeout=WAIT)
    if page.viewport_size["height"] >= 568:
        expect(issue).to_be_in_viewport(ratio=0.96)
    context.set_offline(False)
    reset = page.get_by_role("button", name="Start over", exact=True)
    reset.click()
    page.get_by_role("button", name="Keep draft", exact=True).click()
    expect(issue).to_have_value(note + "\nPoor airflow")
    reset.click()
    page.get_by_role("button", name="Discard draft", exact=True).click()
    expect(issue).to_have_value("")
    expect(page.get_by_test_id("choose-site")).to_be_visible()
    page.go_back()
    expect(page.get_by_test_id(f"job-{day['diagnose_job']}")).to_be_visible(timeout=WAIT)
    expect(draft).to_have_count(0)
    page.get_by_test_id("new-job").click()
    expect(issue).to_have_value("")
    page.go_back()


def check_old_links(page):
    step("get back to assigned work from an obsolete link without exposing its address")
    for path in ("/old/visit?site=private-label", "/_sitemap"):
        page.goto(base + path)
        back = page.get_by_test_id("return-day")
        expect(back).to_be_visible(timeout=8000)
        expect(page.get_by_text("private-label", exact=False)).to_have_count(0)
        if "visit" in path:
            shot(page, "03-old-link")
            audit(page, "old link")
        back.click()
        expect(page.get_by_test_id(f"job-{day['diagnose_job']}")).to_be_visible(timeout=WAIT)
        check_day_identity(page)


def check_manual_controls(web):
    models = web.locator("[data-model-results] label")
    expect(models.first).to_be_visible()
    for control in [*web.get_by_role("link").all(), *models.all()]:
        size = control.bounding_box()
        assert size and min(size["width"], size["height"]) >= 48, (control.inner_text(), size)


def check_manual_upload_link(viewer, team):
    step("upload a PDF for the right model through a separate manager sign-in")
    viewer.get_by_role("tab", name="Library").click()
    upload = viewer.get_by_role("button", name="Upload manual on web", exact=True)
    expect(upload).to_be_visible(timeout=WAIT)
    shot(viewer, "10d-manager-library")
    audit(viewer, "manager library")
    with team.expect_page(timeout=10000) as opened:
        upload.click()
    web = opened.value
    try:
        expect(web.get_by_label("Email address", exact=True)).to_be_visible(timeout=WAIT)
        location = urllib.parse.urlsplit(web.url)
        assert web.url.startswith(base + "/app/sign-in?") and not location.fragment
        assert urllib.parse.parse_qs(location.query) == {"next": ["/admin/documents/new"]}
        web.get_by_label("Email address", exact=True).fill("dispatch@example.test")
        web.get_by_role("button", name="Send code", exact=True).click()
        expect(web.locator("input[name=code]")).to_be_editable(timeout=WAIT)
        web.locator("input[name=code]").fill(sign_in_code("dispatch@example.test"))
        web.get_by_role("button", name="Sign in", exact=True).click()
        expect(web).to_have_url(base + "/admin/documents/new", timeout=WAIT)
        expect(web.get_by_role("heading", name="Upload manual")).to_be_visible()
        title = "AR-48 manual AC48HS991027424A"
        web.get_by_label("PDF", exact=True).set_input_files({
            "name": "service-addendum-for-the-aurora-comfort-ar-48.pdf",
            "mimeType": "application/pdf",
            "buffer": base64.b64decode(day["upload_pdf"]),
        })
        web.get_by_label("Title", exact=True).fill(title)
        web.get_by_label("Find model", exact=True).fill("Aurora")
        web.get_by_role("button", name="Find models", exact=True).click()
        model = web.get_by_role("checkbox", name="Aurora Comfort AR-48", exact=True)
        expect(model).to_be_visible(timeout=WAIT)
        model.check()
        expect(model).to_be_checked()
        submit = web.get_by_role("button", name="Upload and process")
        submit.scroll_into_view_if_needed()
        shot(web, "10e-web-upload")
        assert web.evaluate("document.documentElement.scrollWidth") <= web.viewport_size["width"], "the upload form overflows"
        check_manual_controls(web)
        audit(web, "web manual upload", external_script=True)
        submit.click()
        expect(web.get_by_role("heading", name=title, exact=True)).to_be_visible(timeout=WAIT)
        expect(web.get_by_role("checkbox", name="Aurora Comfort AR-48", exact=True)).to_be_checked()
        expect(web.locator("#manual-progress [role=status]")).to_have_text("Uploaded. Waiting for processing.")
        shot(web, "10f-web-uploaded")
        assert web.evaluate("document.documentElement.scrollWidth") <= web.viewport_size["width"], "manual details overflow"
        check_manual_controls(web)
        audit(web, "manual queued for processing", external_script=True)
    finally:
        web.close()
    expect(upload).to_be_visible()


def with_saved_supplement(route):
    # Extend one successful download. These extra text pages exist only
    # on the phone, so a live fetch cannot make the offline test pass.
    bundle = route.fetch().json()
    for n in range(1, 24):
        book = 1 if n <= 21 else 2
        bundle["pages"].append({
            "id": f"01900000-0000-7000-8003-{n:012d}",
            "document_id": f"01900000-0000-7000-8004-{book:012d}",
            "document_title": "Service guide" if book == 1 else "Wiring supplement",
            "kind": "wiring", "number": n, "text": f"Training example {n}. Relay diagrams.",
            "warnings": [], "image_url": "",
        })
    route.fulfill(json=bundle)


def check_saved_results(page, context):
    step("read a later saved match and return to it in the list")
    field = page.get_by_test_id("library-search")
    field.fill("Training")
    expect(page.get_by_text("20+ saved matches", exact=True)).to_be_visible(timeout=WAIT)
    more = page.get_by_role("button", name="More saved matches", exact=True)
    more.scroll_into_view_if_needed()
    shot(page, "03d-more-matches")
    more.scroll_into_view_if_needed()
    previous = page.get_by_role("button", name="Service guide, page 20", exact=True)
    before = previous.bounding_box()["y"]
    more.click()
    expect(page.get_by_text("23 saved matches", exact=True)).to_be_attached(timeout=WAIT)
    assert abs(previous.bounding_box()["y"] - before) <= 1, "loading more moved the previous result"
    hit = page.get_by_role("button", name="Wiring supplement, page 22", exact=True)
    hit.click()
    reader = page.get_by_label("Manual page", exact=True)
    expect(reader.get_by_text("Training example 22. Relay diagrams.", exact=True)).to_be_visible(timeout=WAIT)
    page.go_back()
    # Check the visible row, not just the input in the hidden list header.
    expect(hit).to_be_in_viewport(timeout=5000)
    shot(page, "03d-return-to-match")
    expect(hit).to_be_in_viewport(timeout=3000)
    expect(field).to_have_value("Training")
    page.get_by_role("button", name="Manual", exact=True).click()
    page.get_by_role("button", name="Wiring supplement, 2 pages", exact=True).click()
    saved = page.get_by_text("2 saved matches", exact=True)
    expect(saved).to_be_visible(timeout=WAIT)
    shot(page, "03d-one-manual")
    audit(page, "search one saved manual")
    context.set_offline(False)
    expect(hit).to_be_in_viewport(timeout=WAIT)
    expect(saved).to_be_visible()
    context.set_offline(True)
    page.get_by_role("button", name="Clear manual filter", exact=True).click()
    expect(page.get_by_role("button", name="Service guide, page 1", exact=True)).to_be_visible(timeout=WAIT)
    expect(field).to_have_value("Training")
    page.get_by_test_id("page-type-filter").click()
    page.get_by_role("button", name="Parts", exact=True).click()
    page.get_by_role("button", name="Show all page types", exact=True).click()
    expect(page.get_by_role("button", name="Service guide, page 1", exact=True)).to_be_in_viewport(timeout=WAIT)
    expect(field).to_have_value("Training")
    # Press where the button first appears. A locator click waits for it
    # to stop moving, hiding jumps that can open a manual page instead.
    clear = page.get_by_role("button", name="Clear search", exact=True).last
    x, y = clear.evaluate("""button => {
        button.scrollIntoView({block: "end", behavior: "instant"});
        const {x, y, width, height} = button.getBoundingClientRect();
        return [x + width / 2, y + height / 2];
    }""")
    page.mouse.click(x, y, delay=120)
    expect(field).to_have_value("")
    expect(field).to_be_in_viewport(ratio=0.99, timeout=3000)
    shot(page, "03d-ready-to-search")


def check_status_bar(page, item):
    """A scrolled list must keep text and controls below the system icons."""
    scroller = item.evaluate_handle("""node => {
        while (node && !['scroll', 'auto'].includes(getComputedStyle(node).overflowY)) {
            node = node.parentElement;
        }
        return node;
    }""")
    initial = scroller.evaluate("node => node.getBoundingClientRect().top")
    chrome = page.context.new_cdp_session(page)
    try:
        chrome.send("Emulation.setSafeAreaInsetsOverride", {"insets": {"top": 44}})
        page.wait_for_function("([node, top]) => Math.abs(node.getBoundingClientRect().top - top - 44) <= 1",
                               arg=[scroller, initial], timeout=3000)
    finally:
        chrome.send("Emulation.setSafeAreaInsetsOverride", {"insets": {}})
        chrome.detach()
    page.wait_for_function("([node, top]) => Math.abs(node.getBoundingClientRect().top - top) <= 1",
                           arg=[scroller, initial], timeout=3000)


def edit_from_sync(page):
    step("change a draft through On this phone and return to the original instrument")
    page.get_by_test_id("visit-connection").click()
    sync = page.get_by_role("heading", name="On this phone", exact=True)
    expect(sync).to_be_visible()
    page.get_by_role("button", name="1 unfinished draft", exact=True).click()
    reading = page.get_by_role("button", name=re.compile("Reading.*Harbor View Dental.*Step 1"))
    reading.click()
    value = page.get_by_test_id("reading-value")
    expect(value).to_have_text("2.1", timeout=WAIT)
    for _ in "2.1":
        page.get_by_test_id("key-back").click()
    expect(value).to_have_text("—")
    for digit in "2.17":
        page.get_by_test_id(f"key-{digit}").click()
    page.get_by_role("button", name="Back to diagnosis", exact=True).click()
    instrument = page.get_by_test_id("instrument-value").filter(visible=True)
    saved = page.get_by_text("Draft saved", exact=True).filter(visible=True)
    expect(instrument).to_have_text("2.17")
    expect(saved).to_be_visible()
    page.go_back()
    expect(reading).to_be_visible()
    page.go_back()
    expect(sync).to_be_visible()
    page.go_back()
    expect(instrument).to_have_text("2.17")
    expect(page.get_by_test_id("record-instrument")).to_contain_text("2.17 µF")
    page.get_by_test_id("enter-reading").click()
    expect(value).to_have_text("2.17")
    page.get_by_test_id("key-back").click()
    page.get_by_role("button", name="Back to diagnosis", exact=True).click()
    expect(instrument).to_have_text("2.1")
    expect(saved).to_be_visible()


def resume_local_reading(page, context):
    step("find the draft separately from the empty sync queue and resume it offline")
    page.get_by_role("tab", name="Profile").click()
    link = page.get_by_role("button", name="1 unfinished draft", exact=True).filter(visible=True)
    expect(link).to_be_visible(timeout=WAIT)
    expect(page.get_by_text("Everything synced", exact=True).filter(visible=True)).to_have_count(0)
    context.set_offline(True)
    status = page.get_by_role("button", name=re.compile("^Sync status: Offline.*Waiting, 0.*Needs attention, 0"))
    expect(status).to_be_visible()
    shot(page, "12c-offline-profile")
    status.click()
    # Profile has a link with the same name throughout the transition.
    expect(page.get_by_role("heading", name="On this phone", exact=True)).to_be_visible()
    expect(status).not_to_be_visible()
    link.click()
    reading = page.get_by_role("button", name=re.compile("Reading.*Harbor View Dental.*Step 1"))
    expect(reading).to_be_in_viewport(ratio=0.98, timeout=WAIT)
    shot(page, "12ca-unfinished-work")
    audit(page, "drafts")
    reading.click()
    expect(page.get_by_test_id("reading-value")).to_have_text("2.1", timeout=WAIT)
    page.get_by_role("button", name="Back to diagnosis", exact=True).click()
    page.go_back()
    expect(reading).to_be_visible()
    page.go_back()
    page.get_by_role("button", name="Done", exact=True).click()
    page.get_by_test_id("sign-out").click()
    page.get_by_text("1 unsent draft", exact=True).click()
    expect(reading).to_be_visible()
    page.go_back()
    expect(page.get_by_test_id("sign-out")).to_be_visible()
    expect(page.get_by_test_id("confirm-sign-out")).to_have_count(0)
    context.set_offline(False)


def accept_pending(page, held):
    # The phone can open the local draft after 1.5 seconds. The sync request
    # may reach Playwright later. Measure both rectangles in one visible frame.
    accept = page.get_by_test_id("accept-conclusion")
    sample = accept.evaluate_handle("""button => {
        const result = {};
        function measure() {
            const spinners = button.querySelectorAll('[role="progressbar"]');
            const spinner = spinners[0];
            if (spinners.length === 1 && !spinner.closest('[aria-hidden="true"]') &&
                spinner.checkVisibility({checkOpacity: true, checkVisibilityCSS: true})) {
                const a = button.getBoundingClientRect(), b = spinner.getBoundingClientRect();
                if (b.width && b.height) {
                    result.offset = Math.abs((a.left + a.right - b.left - b.right) / 2);
                    return;
                }
            }
            if (button.isConnected) result.frame = requestAnimationFrame(measure);
        }
        button.addEventListener("click", () => {
            result.frame = requestAnimationFrame(measure);
        }, {capture: true, once: true});
        return result;
    }""")
    try:
        with page.expect_request("**/v1/sync", timeout=WAIT) as sending:
            accept.click()
        page.wait_for_function("s => s.offset !== undefined", arg=sample, timeout=5000)
        offset = sample.evaluate("s => s.offset")
        assert offset < 2, f"Acceptance spinner off center by {offset} px"
        assert len(held) == 1 and held[0].request == sending.value
    except Exception:
        if held:
            held.pop().abort("aborted")
        raise
    finally:
        sample.evaluate("s => cancelAnimationFrame(s.frame)")
        sample.dispose()


def field_day(page, context):
    """The technician's day, screen by screen."""
    step("sign in with an emailed code")
    page.goto(base + "/")
    expect(page.get_by_test_id("email")).to_be_visible(timeout=WAIT)
    expect(page.get_by_role("heading", name="Welcome back")).to_be_visible()
    help_button = page.get_by_role("button", name="No invite or code?")
    help_button.click()
    expect(page.get_by_text("Email your administrator", exact=True)).to_be_visible()
    help_button.click()
    shot(page, "01-sign-in")
    audit(page, "sign-in")
    page.get_by_test_id("email").fill(day["tech_email"])
    page.get_by_test_id("send-code").click()
    expect(page.get_by_test_id("code")).to_be_attached(timeout=WAIT)
    # An address correction keeps the original input and requests a fresh code.
    page.get_by_role("button", name="Change email", exact=True).click(timeout=2500)
    expect(page.get_by_test_id("email")).to_have_value(day["tech_email"])
    page.get_by_test_id("send-code").click()
    expect(page.get_by_test_id("code")).to_be_editable()
    shot(page, "02-code")
    resend = page.get_by_role("button", name=re.compile("^Send a new code"))
    expect(resend).to_be_in_viewport(ratio=0.98, timeout=2500)
    newest_code = sign_in_code(day["tech_email"])
    wrong_code = "000000" if newest_code != "000000" else "111111"
    page.get_by_test_id("code").fill(wrong_code)
    error = page.get_by_text("Enter the newest code sent to the address above.")
    expect(error).to_be_visible()
    expect(resend).to_be_in_viewport(ratio=0.98)
    screen = page.viewport_size
    page.set_viewport_size({"width": 320, "height": 440})
    expect(page.get_by_test_id("code")).to_be_in_viewport(ratio=0.98)
    expect(error).to_be_in_viewport(ratio=0.98)
    expect(resend).to_be_in_viewport(ratio=0.98)
    page.set_viewport_size(screen)
    shot(page, "02a-wrong-code")
    expect(page.get_by_text(day["tech_email"], exact=True)).to_be_visible()
    prefetch = "**/v1/library/prefetch?*"
    page.route(prefetch, lambda route: route.abort("internetdisconnected"))
    # Day and History have the unit, session and report in the scoped list.
    # A read per row can spend the entire request allowance on one screen.
    individual_reads = []

    def count_job_reads(request):
        if request.method == "GET" and request.url.startswith(base + "/v1/jobs/"):
            individual_reads.append(request.url)

    page.on("request", count_job_reads)
    page.get_by_test_id("code").fill(newest_code)
    expect(page.get_by_test_id(f"job-{day['diagnose_job']}")).to_be_visible(timeout=WAIT)
    row = page.get_by_test_id(f"job-{day['diagnose_job']}")
    expect(row).to_contain_text("Assigned to you", timeout=WAIT)
    expect(row).to_contain_text("S/N AC2291047", timeout=WAIT)
    expect(row).to_contain_text("No pages saved", timeout=WAIT)
    closed_job = page.get_by_text("Weak cooling in the afternoon", exact=True)
    expect(closed_job).to_have_count(0)
    history_path = re.compile(r"/v1/jobs\?.*view=history")
    held_history = []
    page.route(history_path, lambda route: held_history.append(route), times=1)
    with page.expect_request(history_path, timeout=WAIT):
        page.get_by_test_id("finished-jobs").click()
    expect(closed_job).to_be_visible(timeout=3200)
    saved_history = page.get_by_text("Saved visits", exact=True)
    expect(saved_history).to_be_visible()
    saved_history_y = closed_job.bounding_box()["y"]
    shot(page, "03a-checking-history")
    with page.expect_response(history_path, timeout=WAIT) as past:
        held_history[0].continue_()
    expect(saved_history).to_have_count(0, timeout=WAIT)
    visits = past.value.json()["items"]
    assert visits and all(v["status"] in ("closed", "cancelled") for v in visits)
    expect(closed_job).to_be_visible(timeout=WAIT)
    assert abs(closed_job.bounding_box()["y"] - saved_history_y) <= 1, "first History result moved"
    page.get_by_role("button", name="Today’s jobs").click()
    expect(closed_job).to_have_count(0)
    # Age the cached queries, then return to the foreground. Only the list
    # needs an automatic refresh. Keep the clock advanced until the query
    # client finishes resuming paused mutations and checks its observers.
    with page.expect_response(lambda response: response.url.startswith(base + "/v1/jobs?"), timeout=WAIT):
        resume_after_idle(page)
    page.remove_listener("request", count_job_reads)
    assert not individual_reads, f"fetched {len(individual_reads)} individual jobs while loading Day and History"
    # The fixture operates in UTC, independently of the technician's phone.
    company_today = page.evaluate("""() => new Intl.DateTimeFormat('en-GB', {
        timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short',
    }).format(new Date())""")
    expect(page.get_by_text(company_today, exact=True).first).to_be_visible(timeout=6000)
    check_status_bar(page, page.get_by_role("heading", name="Today", exact=True))
    shot(page, "03-jobs")
    audit(page, "jobs")
    open_slow_day(page)

    step("open the exact model manual and a saved unit from a job")
    check_saved_history(page)
    page.get_by_test_id(f"job-{day['diagnose_job']}").click()
    expect(page.get_by_test_id("job-primary")).to_be_visible(timeout=WAIT)
    page.get_by_role("button", name=re.compile("^Service manual")).click()
    expect(page.get_by_test_id("manual-model")).to_contain_text("Aurora Comfort AR-48", timeout=WAIT)
    retry_manual = page.get_by_role("button", name="Retry download", exact=True)
    expect(retry_manual).to_be_visible(timeout=9000)
    page.unroute(prefetch)

    def different_unit(route):
        bundle = route.fetch().json()
        bundle["equipment_model_id"] = "01900000-0000-7000-8000-000000000099"
        for item in bundle["pages"]:
            item["document_title"] = "Other model"
        route.fulfill(json=bundle)

    page.route(prefetch, different_unit)
    retry_manual.click()
    verify_unit = page.get_by_role("button", name="Check unit again", exact=True)
    expect(verify_unit).to_be_visible(timeout=9000)
    expect(page.get_by_text("Other model", exact=True)).to_have_count(0)
    page.unroute(prefetch)
    page.route(prefetch, with_saved_supplement, times=1)
    with page.expect_response(prefetch) as saved:
        verify_unit.click()
    assert saved.value.ok
    expect(page.get_by_text("AR-48 Service Manual", exact=True).first).to_be_visible(timeout=WAIT)
    # A saved result can be tapped while the preceding request is in flight.
    # Check the reply for the search we entered, even when replies overlap.
    def library_reply(term, *, kind=None):
        def matches(response):
            if not response.url.startswith(base + "/v1/library/search?"):
                return False
            query = urllib.parse.parse_qs(urllib.parse.urlsplit(response.url).query)
            return query.get("q") == [term] and query.get("kind") == ([kind] if kind else None)

        return matches

    held_library = []
    search_path = "**/v1/library/search?*"
    page.route(search_path, lambda route: held_library.append(route), times=1)
    with page.expect_request(search_path) as requested:
        page.get_by_test_id("library-search").fill("E7")
    saved_code = page.get_by_text(re.compile(r"^\d+ saved match"))
    expect(saved_code).to_be_visible(timeout=3200)
    fault_code = page.get_by_role("button", name=re.compile("^Fault code E7"))
    expect(fault_code).to_be_visible()
    saved_code_y = fault_code.bounding_box()["y"]
    shot(page, "03a-checking-library")
    held_library[0].continue_()
    expect(saved_code).to_have_count(0, timeout=WAIT)
    token = page.evaluate("localStorage.getItem('dd.token')")
    _, visit = api("GET", f"/v1/jobs/{day['diagnose_job']}", token)
    model = visit["asset"]["equipment_model_id"]
    assert f"equipment_model_id={model}" in requested.value.url
    expect(fault_code).to_be_visible(timeout=WAIT)
    assert abs(fault_code.bounding_box()["y"] - saved_code_y) <= 1, "first fault result moved"
    shot(page, "03a-unit-manual")
    audit(page, "manual for this equipment")
    step("reject a manual search response for another model and retry the same query")
    def other_family(route):
        original = route.fetch()
        assert original.ok
        data = original.json()
        assert data["equipment_model_id"] == model
        data["equipment_model_id"] = "01999724-7596-7707-8a20-fd53f31d5d35"
        assert data["fault_codes"][0]["code"] == "E4"
        route.fulfill(response=original, json=data)

    page.route(search_path, other_family, times=1)
    page.get_by_test_id("library-search").fill("E4")
    expect(page.get_by_text(re.compile("^Could not verify the manual for this model"))).to_be_visible(timeout=WAIT)
    fault_four = page.get_by_role("button", name=re.compile("^Fault code E4"))
    expect(fault_four).to_have_count(0)
    shot(page, "03a-unverified-family")
    page.get_by_role("button", name="Retry online search", exact=True).click()
    expect(fault_four).to_be_visible(timeout=WAIT)
    expect(page.get_by_test_id("library-search")).to_have_value("E4")
    step("find and open a one-digit fault without losing a leading zero on a part number")
    library_field = page.get_by_test_id("library-search")
    with page.expect_response(library_reply("003-420")) as numeric_part:
        library_field.fill("003-420")
    assert numeric_part.value.json()["parts"][0]["part_number"] == "003-420"
    part = page.get_by_role("button", name="003-420, AR-48 Service Manual, page 6, Inlet sensor", exact=True)
    expect(part).to_be_visible(timeout=WAIT)
    shot(page, "03a-part-number")
    context.set_offline(True)
    expect(saved_code).to_be_visible(timeout=WAIT)
    expect(part).to_be_visible(timeout=WAIT)
    expect(page.get_by_text("Inlet sensor", exact=True)).to_be_visible()
    shot(page, "03a-saved-part")
    part.click()
    expect(page.get_by_text("Showing page text offline.")).to_be_visible(timeout=WAIT)
    expect(page.get_by_text("PAGE 6", exact=True).filter(visible=True).first).to_be_in_viewport(timeout=WAIT)
    sensor = page.get_by_text(re.compile("003-420 inlet sensor")).filter(visible=True)
    expect(sensor).to_be_visible(timeout=WAIT)
    sensor.scroll_into_view_if_needed()
    shot(page, "03a-saved-part-open")
    page.go_back()
    expect(library_field).to_have_value("003-420", timeout=WAIT)
    context.set_offline(False)
    with page.expect_response(library_reply("7")) as single:
        library_field.fill("7")
    assert single.value.json()["fault_codes"][0]["code"] == "7"
    digit = page.get_by_role("button", name=re.compile("^Fault code 7:"))
    expect(digit).to_be_visible(timeout=WAIT)
    context.set_offline(True)
    expect(saved_code).to_be_visible(timeout=WAIT)
    expect(page.get_by_role("button", name=re.compile("^Fault code ")).first).to_have_accessible_name(
        "Fault code 7: Inlet sensor fault, AR-48 Service Manual, page 3, Likely: Sensor connection"
    )
    shot(page, "03a-one-digit")
    digit.click()
    expect(page.get_by_text("Showing page text offline.")).to_be_visible(timeout=WAIT)
    expect(page.get_by_text("PAGE 3", exact=True).filter(visible=True).first).to_be_in_viewport(timeout=WAIT)
    page_text = page.get_by_text(re.compile("7 Inlet sensor fault")).filter(visible=True)
    expect(page_text).to_be_visible(timeout=WAIT)
    page_text.scroll_into_view_if_needed()
    shot(page, "03a-one-digit-open")
    page.go_back()
    expect(library_field).to_have_value("7", timeout=WAIT)
    context.set_offline(False)
    broken_search = "**/v1/library/search?*"
    page.route(broken_search, lambda route: route.abort("internetdisconnected"))
    page.get_by_test_id("library-search").fill("fan")
    retry_search = page.get_by_role("button", name="Retry online search", exact=True)
    expect(retry_search).to_be_visible(timeout=9000)
    expect(fault_code).to_be_visible(timeout=WAIT)
    shot(page, "03b-recovered-search")
    page.unroute(broken_search)
    with page.expect_response(library_reply("fan")) as recovered:
        retry_search.click()
    assert recovered.value.ok
    expect(retry_search).to_have_count(0, timeout=WAIT)

    step("find the wiring for this unit online and from the same saved manual")
    page_type = page.get_by_test_id("page-type-filter")
    page_type.click()
    shot(page, "03b-page-types")
    with page.expect_response(library_reply("fan", kind="wiring")) as filtered:
        page.get_by_role("button", name="Wiring", exact=True).click()
    assert filtered.value.ok
    filters = urllib.parse.parse_qs(urllib.parse.urlsplit(filtered.value.url).query)
    assert filters == {"q": ["fan"], "equipment_model_id": [model], "kind": ["wiring"]}, filters
    assert [hit["number"] for hit in filtered.value.json()["hits"]] == [5]
    diagram = page.get_by_role("button", name="AR-48 Service Manual, page 5", exact=True)
    expect(diagram).to_be_visible(timeout=WAIT)
    expect(fault_code).to_have_count(0)
    shot(page, "03b-wiring")
    diagram_y = diagram.bounding_box()["y"]
    context.set_offline(True)
    expect(page.get_by_text("1 saved match", exact=True)).to_be_visible(timeout=WAIT)
    expect(diagram).to_be_visible()
    assert abs(diagram.bounding_box()["y"] - diagram_y) <= 1, "wiring page moved on loss of signal"
    shot(page, "03b-wiring-saved")
    page_type.click()
    page.get_by_role("button", name="All page types", exact=True).click()
    expect(fault_code).to_be_visible(timeout=WAIT)
    context.set_offline(False)
    expect(page.get_by_test_id("library-search")).to_have_value("fan")

    step("keep manual text readable when the signed scan fails")
    def broken_scan(route):
        detail = route.fetch().json()
        detail["image_url"] = base + "/fixture/missing-scan.png"
        route.fulfill(json=detail)
    page.get_by_test_id("library-search").fill("E7")
    page.route("**/v1/library/pages/*", broken_scan, times=1)
    fault_code.click()
    retry_scan = page.get_by_role("button", name="Retry scan", exact=True)
    expect(retry_scan).to_be_visible(timeout=6000)
    expect(page.get_by_text(re.compile("^Fault codes. E4"))).to_be_visible()
    shot(page, "03c-scan-failed")
    retry_scan.click()
    expect(page.get_by_test_id("page-tab")).to_be_visible(timeout=WAIT)
    expect(retry_scan).to_have_count(0)
    page.go_back()
    expect(page.get_by_test_id("library-search")).to_have_value("E7")
    page.go_back()
    expect(page.get_by_test_id("job-primary")).to_be_visible(timeout=WAIT)
    context.set_offline(True)
    page.get_by_role("button", name="Equipment", exact=True).click()
    expect(page.get_by_text("AC2291047", exact=True).filter(visible=True)).to_be_visible(timeout=WAIT)
    expect(page.get_by_text("Saved job details", exact=True)).to_be_visible(timeout=WAIT)
    page.get_by_role("button", name="Service manual", exact=True).click()
    expect(page.get_by_test_id("manual-model")).to_contain_text("Aurora Comfort AR-48", timeout=WAIT)
    page.get_by_test_id("library-search").fill("E7")
    expect(fault_code).to_be_visible(timeout=WAIT)
    fault_code.click()
    expect(page.get_by_text("Showing page text offline.")).to_be_visible(timeout=WAIT)
    page.go_back()
    expect(page.get_by_test_id("library-search")).to_have_value("E7")
    check_saved_results(page, context)
    page.get_by_role("button", name="Specifications, page 1, AR-48 Service Manual", exact=True).click()
    expect(page.get_by_text("Warnings on this page", exact=True)).to_be_visible()
    page_text = page.get_by_text(re.compile("^Specifications. AR-48"))
    page_text.scroll_into_view_if_needed()
    expect(page_text).to_be_in_viewport(ratio=0.25)
    shot(page, "03d-saved-warning")
    page.get_by_role("button", name="Next page, page 2", exact=True).click()
    expect(page.get_by_text(re.compile("^Outdoor fan motor checks"))).to_be_visible(timeout=WAIT)
    turn_back = page.get_by_role("button", name="Previous page, page 1", exact=True)
    expect(turn_back).to_be_in_viewport(ratio=0.98)
    shot(page, "03e-next-page-offline")
    turn_back.click()
    expect(page.get_by_text("Warnings on this page", exact=True)).to_be_visible(timeout=WAIT)
    expect(page.get_by_role("button", name="Done reading", exact=True)).to_be_in_viewport(ratio=0.99)
    context.set_offline(False)
    repeat_downloads = []

    def count_downloads(request):
        if request.url.startswith(base + "/v1/library/prefetch?"):
            repeat_downloads.append(request.url)

    page.on("request", count_downloads)
    page.goto(base + "/")

    step("find current and past jobs online and in saved copies")
    page.get_by_test_id("find-job").click()
    lookup = page.get_by_test_id("job-search")
    target = page.get_by_test_id(f"job-{day['diagnose_job']}").filter(visible=True)
    held_lookup = []
    address_lookup = re.compile(r"/v1/jobs\?.*q=1200")
    page.route(address_lookup, lambda route: held_lookup.append(route), times=1)
    with page.expect_request(address_lookup):
        lookup.fill("1200 Harbor")
    expect(target).to_contain_text("1200 Harbor Way", timeout=3200)
    saved_jobs = page.get_by_text("Searching saved jobs", exact=True)
    expect(saved_jobs).to_be_visible()
    saved_target_y = target.bounding_box()["y"]
    shot(page, "03a-checking-search")
    held_lookup[0].continue_()
    expect(saved_jobs).to_have_count(0, timeout=WAIT)
    expect(target).to_contain_text("1200 Harbor Way", timeout=WAIT)
    assert abs(target.bounding_box()["y"] - saved_target_y) <= 1, "first matching job moved"
    lookup.fill("AC2291047")
    expect(target).to_be_visible(timeout=WAIT)
    expect(target).to_contain_text("Harbor View Dental", timeout=WAIT)
    expect(target).to_contain_text("AC2291047")
    page.remove_listener("request", count_downloads)
    assert not repeat_downloads, "Day downloaded a complete, recently saved model again"
    shot(page, "03a-find-job")
    audit(page, "find job")
    target.click()
    expect(page.get_by_test_id("job-primary")).to_contain_text("Start diagnosis", timeout=WAIT)
    destination = page.get_by_role("button", name="Open in Maps, 1200 Harbor Way", exact=True)
    expect(destination).to_be_visible(timeout=WAIT)
    page.get_by_role("button", name="Copy address", exact=True).click()
    expect(page.get_by_text("Address copied", exact=True)).to_be_visible(timeout=WAIT)
    assert page.evaluate("navigator.clipboard.readText()") == "1200 Harbor Way"
    shot(page, "03b-address")
    # Open the full history only after checking equipment from a saved job alone.
    page.get_by_role("button", name="Service history", exact=True).click()
    page.get_by_role("button", name="Back to visit", exact=True).click(timeout=WAIT)
    expect(page.get_by_test_id("job-primary")).to_be_visible(timeout=WAIT)
    back = page.get_by_role("button", name="Back", exact=True)
    expect(back).to_be_in_viewport(ratio=0.99)
    back.click()
    expect(lookup).to_have_value("AC2291047")
    clear = page.get_by_role("button", name="Clear search", exact=True)
    expect(clear).to_be_in_viewport(ratio=0.99)
    assert clear.bounding_box()["x"] + clear.bounding_box()["width"] <= page.viewport_size["width"]
    assert page.evaluate("document.documentElement.scrollWidth <= window.innerWidth")
    clear.click()
    expect(lookup).to_have_value("")
    # A temporary outage permits a saved result. An access refusal does not.
    retry_lookup = re.compile(r"/v1/jobs\?.*q=Harbor")
    page.route(retry_lookup, lambda route: route.fulfill(status=503, json={"code": "degraded"}), times=1)
    lookup.fill("Harbor View")
    expect(page.get_by_text("Searching saved jobs", exact=True)).to_be_visible(timeout=WAIT)
    expect(target).to_contain_text("1200 Harbor Way", timeout=WAIT)
    page.route(retry_lookup, lambda route: route.fulfill(status=403, json={"code": "forbidden"}), times=1)
    page.get_by_role("button", name="Try again", exact=True).click()
    expect(page.get_by_text("Could not search jobs", exact=True)).to_be_visible(timeout=WAIT)
    expect(target).to_have_count(0)
    context.set_offline(True)
    lookup.fill("harbor view")
    expect(page.get_by_text("Could not search jobs", exact=True)).to_be_visible(timeout=WAIT)
    expect(page.get_by_role("button", name="Try again", exact=True)).to_have_count(0)
    expect(target).to_have_count(0)
    held_retry = []
    retry_path = re.compile(r"/v1/jobs\?.*q=harbor")
    page.route(retry_path, lambda route: held_retry.append(route), times=1)
    with page.expect_request(retry_path, timeout=WAIT):
        context.set_offline(False)
    checking = page.get_by_role("progressbar", name="Checking access", exact=True)
    expect(checking).to_be_visible(timeout=WAIT)
    expect(checking.get_by_role("progressbar")).to_have_count(0)
    expect(target).to_have_count(0)
    held_retry[0].continue_()
    expect(target).to_contain_text("1200 Harbor Way", timeout=WAIT)
    lookup.fill("no-such-site")
    expect(page.get_by_text("No matching jobs", exact=True)).to_be_visible(timeout=WAIT)
    context.set_offline(True)
    lookup.fill("1200 harbor")
    expect(page.get_by_text("Offline · Saved jobs", exact=True)).to_be_visible(timeout=WAIT)
    expect(target).to_contain_text("1200 Harbor Way", timeout=WAIT)
    search_screen = page.viewport_size
    page.set_viewport_size({"width": 320, "height": 300})
    expect(target.get_by_text(re.compile("AC2291047"))).to_be_in_viewport(ratio=0.98, timeout=3000)
    expect(target.get_by_text("Open", exact=True)).to_be_in_viewport(ratio=0.98, timeout=3000)
    shot(page, "03a-saved-keyboard")
    page.set_viewport_size(search_screen)
    lookup.fill("AR-48")
    expect(target).to_contain_text("Aurora Comfort AR-48", timeout=WAIT)
    lookup.fill("Aurora Comfort AR-48TC")
    expect(target).to_contain_text("Aurora Comfort AR-48TC", timeout=WAIT)
    lookup.fill("Weak cooling")
    expect(page.get_by_text("Weak cooling in the afternoon", exact=True)).to_be_visible(timeout=WAIT)
    shot(page, "03a-saved-jobs")
    context.set_offline(False)
    page.get_by_role("button", name="Back", exact=True).click()

    expect(page).to_have_url(base + "/", timeout=WAIT)
    expect(page.get_by_test_id("new-job")).to_be_visible(timeout=WAIT)

    step("keep controls visible when artwork cannot load")
    page.route("**/assets/assets/studio.*.png", lambda route: route.abort("internetdisconnected"))
    page.route("**/assets/icons/*", lambda route: route.abort("internetdisconnected"))
    page.reload()
    add = page.get_by_test_id("new-job")
    expect(add).to_be_visible(timeout=WAIT)
    expect(add).not_to_be_empty()
    expect(add).to_have_text(re.compile(r"\S"))
    if page.viewport_size["width"] >= 360:
        row = page.get_by_test_id(f"job-{day['diagnose_job']}")
        symbol = row.get_by_test_id("job-symbol")
        expect(symbol).to_be_visible(timeout=WAIT)
        expect(symbol).to_have_text(re.compile(r"\S"))
    shot(page, "03b-blocked-icons")
    page.unroute("**/assets/icons/*")
    page.unroute("**/assets/assets/studio.*.png")

    step("refresh the stored sign-in deadline after reopening an active session")
    page.evaluate("""() => {
        const value = JSON.parse(localStorage.getItem("dd.profile"))
        value.expiresAt = new Date(Date.now() + 300000).toISOString()
        localStorage.setItem("dd.profile", JSON.stringify(value))
    }""")
    with page.expect_response(base + "/v1/me", timeout=WAIT) as profile:
        page.reload()
    assert profile.value.ok
    account = profile.value.json()
    assert "token" not in account and "device_proof" not in account
    page.wait_for_function("end => JSON.parse(localStorage.getItem('dd.profile'))?.expiresAt === end",
                           arg=account["expires_at"], timeout=WAIT)
    expect(page.get_by_test_id(f"job-{day['diagnose_job']}")).to_be_visible(timeout=WAIT)

    step("return to Day from a job opened without navigation history")
    page.goto(f"{base}/job/{day['diagnose_job']}")
    expect(page.get_by_test_id("job-primary")).to_be_visible(timeout=WAIT)
    page.get_by_role("button", name="Return to workday", exact=True).click(timeout=5000)
    expect(page.get_by_test_id(f"job-{day['diagnose_job']}")).to_be_visible(timeout=WAIT)

    check_refused_headers(page, context)
    step("keep a visit private offline after the server withdraws access")
    visit = day['diagnose_job']
    url = f"{base}/job/{visit}"
    path = f"{base}/v1/jobs/{visit}"
    page.route(path, lambda route: route.fulfill(status=404, json={"code":"not_found"}))
    page.goto(url)
    expect(page.get_by_test_id("record-unavailable")).to_be_visible(timeout=WAIT)
    page.unroute(path)
    page.route(path, lambda route: route.abort("internetdisconnected"))
    page.reload()
    expect(page.get_by_test_id("record-unavailable")).to_be_visible(timeout=10000)
    expect(page.get_by_test_id("job-primary")).to_have_count(0)
    page.unroute(path)
    page.get_by_test_id("retry-record").click()
    expect(page.get_by_test_id("job-primary")).to_be_visible(timeout=WAIT)

    check_old_links(page)
    check_unfinished_job(page, context)
    step("recover from missing records and blocked job reads without navigation history")
    missing = "01999724-7596-7707-8a20-fd53f31d5999"
    for route in ("job/{}/start", "job/{}/close", "job/{}/identify", "job/{}", "session/{}", "session/{}/close", "fix/{}", "asset/{}"):
        page.goto(base + "/" + route.format(missing))
        expect(page.get_by_test_id("record-unavailable")).to_be_visible(timeout=WAIT)
        expect(page.get_by_test_id("retry-record")).to_have_count(0)
        if route.endswith("start"):
            shot(page, "03-missing-job")
            audit(page, "missing job")
    blocked = f"**/v1/jobs/{missing}"
    page.route(blocked, lambda route: route.abort("internetdisconnected"))
    page.goto(f"{base}/job/{missing}/start")
    expect(page.get_by_test_id("retry-record")).to_be_visible(timeout=WAIT)
    expect(page.get_by_text("There is no saved copy on this phone.", exact=False)).to_be_visible()
    page.unroute(blocked)
    page.get_by_test_id("retry-record").click()
    expect(page.get_by_text("This record is missing or you no longer have access to it.")).to_be_visible(timeout=WAIT)
    page.get_by_test_id("return-day").click()
    expect(page.get_by_test_id(f"job-{day['diagnose_job']}")).to_be_visible(timeout=WAIT)
    check_day_identity(page)

    step("use manual entry when camera access is denied")
    context.grant_permissions([], origin=base)
    page.goto(f"{base}/job/{day['identify_job']}/identify")
    expect(page.get_by_test_id("manual-entry")).to_be_visible(timeout=WAIT)
    expect(page.get_by_role("button", name="Open Settings")).to_have_count(0)
    expect(page.get_by_text("Allow camera access", exact=True)).to_be_visible()
    shot(page, "04-camera-blocked")
    page.get_by_test_id("manual-entry").click()
    expect(page.get_by_test_id("make")).to_be_editable(timeout=WAIT)
    page.get_by_role("button", name="Enter manufacturer", exact=True).click(timeout=5000)
    expect(page.get_by_test_id("make")).to_be_focused()
    page.get_by_test_id("make").fill("Test manufacturer")
    page.get_by_role("button", name="Enter model", exact=True).click()
    expect(page.get_by_test_id("model")).to_be_focused()
    page.get_by_test_id("model").fill("Test unit")
    expect(page.get_by_test_id("choose-site")).to_be_in_viewport(ratio=1)
    step("keep typed details when switching back from the camera")
    page.get_by_role("button", name="Scan nameplate", exact=True).click()
    page.get_by_test_id("manual-entry").click(timeout=WAIT)
    expect(page.get_by_test_id("make")).to_have_value("Test manufacturer")
    expect(page.get_by_test_id("model")).to_have_value("Test unit")
    expect(page.get_by_test_id("choose-site")).to_be_in_viewport(ratio=1)
    context.clear_permissions()
    context.grant_permissions(["camera", "clipboard-read", "clipboard-write"], origin=base)
    page.goto(base + "/")
    expect(page.get_by_test_id(f"job-{day['identify_job']}")).to_be_visible(timeout=WAIT)

    step("identify the unknown unit from its nameplate")
    page.get_by_role("button", name=re.compile("^Kitchen unit blowing warm air")).click(timeout=5000)
    expect(page.get_by_test_id("job-primary")).to_contain_text("Scan the nameplate", timeout=WAIT)
    expect(page.get_by_text("Cancel job", exact=True)).to_have_count(0)
    expect(page.get_by_role("button", name="Manage job")).to_be_in_viewport(ratio=1)
    expect(page.get_by_test_id("choose-asset")).to_be_in_viewport(ratio=1)
    expect(page.get_by_role("button", name="Enter details manually")).to_be_in_viewport(ratio=1)
    shot(page, "04-job-without-unit")
    audit(page, "job")
    check_unit_picker(page)
    page.get_by_test_id("job-primary").click()
    allow = page.get_by_test_id("allow-camera")
    shutter = page.get_by_test_id("shutter")
    expect(allow.or_(shutter)).to_be_visible(timeout=WAIT)
    if allow.is_visible():
        allow.click()
    expect(shutter).to_be_enabled(timeout=WAIT)
    page.wait_for_timeout(1500)  # the fake camera delivers frames
    shot(page, "05-camera")
    video = page.locator("video")
    expect(video).to_be_visible()
    preview = video.evaluate("""el => {
      const style = getComputedStyle(el)
      return { mirrored: new DOMMatrixReadOnly(style.transform === 'none' ? undefined : style.transform).a < 0,
        fit: style.objectFit, width: el.videoWidth }
    }""")
    assert preview["width"] > 0 and not preview["mirrored"] and preview["fit"] == "contain", preview
    shutter.click()
    expect(page.get_by_test_id("make")).to_have_value("Aurora Comfort", timeout=WAIT)
    shot(page, "06-nameplate-review")
    library_match = page.get_by_text(re.compile("^Matches Aurora Comfort.*in the library"))
    expect(library_match).to_be_visible()
    assert library_match.evaluate("""el => {
        const box = el.getBoundingClientRect()
        return el.scrollWidth <= el.clientWidth + 1 && el.scrollHeight <= el.clientHeight + 1 &&
          box.left >= 0 && box.right <= window.innerWidth
    }"""), "the unit match runs off the phone"
    audit(page, "nameplate review")
    expect(page.get_by_test_id("choose-site")).to_be_in_viewport(ratio=1)
    step("check a serial number against the whole nameplate without losing an edit")
    photo = page.get_by_role("button", name="Enlarge nameplate photo")
    expect(photo).to_be_visible()
    assert photo.locator("img").evaluate("img => getComputedStyle(img).objectFit") == "contain"
    serial = page.get_by_test_id("serial")
    label_serial = "AC2304418"
    # The assistant read the serial below the acceptance threshold. The
    # input needs manual entry, with the warning attached to this field.
    expect(serial).to_have_value("")
    expect(serial).to_have_accessible_description("Not found")
    expect(serial).not_to_have_attribute("aria-invalid", "true")
    expect(page.get_by_test_id("model")).to_have_accessible_description("")
    serial.fill("Check this serial")
    expect(serial).to_have_accessible_description("")
    photo.click()
    expect(page.get_by_role("button", name="Zoom in", exact=True)).to_be_visible(timeout=WAIT)
    enlarged = page.get_by_role("img", name="Nameplate photo")
    expect(enlarged).to_be_visible()
    width = enlarged.bounding_box()["width"]
    page.get_by_role("button", name="Zoom in", exact=True).click()
    page.wait_for_function("([img, width]) => img.getBoundingClientRect().width > width * 1.4",
                           arg=[enlarged.element_handle(), width], timeout=5000)
    shot(page, "06a-serial-check")
    audit(page, "enlarged nameplate")
    page.get_by_role("button", name="Fit photo", exact=True).click()
    page.wait_for_function("([img, width]) => img.getBoundingClientRect().width <= width + 1",
                           arg=[enlarged.element_handle(), width], timeout=5000)
    page.get_by_role("button", name="Back to equipment", exact=True).click()
    expect(serial).to_have_value("Check this serial")
    step("recheck a corrected nameplate against units already on file")
    with page.expect_request(lambda req: req.url.startswith(base + "/v1/assets?")
                             and urllib.parse.parse_qs(urllib.parse.urlsplit(req.url).query).items()
                             >= {"manufacturer": ["Aurora Comfort"], "serial": ["AC2291047"]}.items(),
                             timeout=6000):
        serial.fill("AC2291047")
    match = page.get_by_role("button", name="Review matching unit")
    expect(match).to_be_in_viewport(ratio=1)
    match.click()
    expect(page.get_by_text("Already on file", exact=True)).to_be_visible()
    expect(page.get_by_text("Harbor View Dental · S/N AC2291047", exact=True)).to_be_visible()
    expect(page.get_by_role("button", name="Enlarge nameplate photo")).to_be_visible()
    expect(page.get_by_text("R-454B · 208-230/1/60", exact=True)).to_be_visible()
    shot(page, "06c-matching-photo")
    different = page.get_by_role("button", name="It is a different unit")
    different.click()
    expect(serial).to_have_value("AC2291047")
    model = page.get_by_test_id("model")
    model.fill("AR-47TC")
    match.click()
    expect(page.get_by_text("Check the model", exact=True)).to_be_in_viewport(ratio=1)
    expect(page.get_by_text(re.compile("AR-47TC.*AR-48TC"))).to_be_in_viewport(ratio=1)
    shot(page, "06d-check-model")
    audit(page, "matching serial with a different model")
    different.click()
    expect(model).to_have_value("AR-47TC")
    model.fill("AR-48TC")
    serial.fill(label_serial)
    matched = page.get_by_text("Model matched", exact=True)
    expect(matched).to_be_visible()
    page.get_by_test_id("make").fill("Different manufacturer")
    expect(matched).to_have_count(0)
    page.get_by_test_id("make").fill("Aurora Comfort")
    expect(matched).to_be_visible()
    # The search box must not be replaced under a finger by an unrelated
    # site when the directory arrives on a slow connection.
    lookup = "**/v1/sites?*"
    delayed = []
    page.route(lookup, lambda route: delayed.append(route), times=1)
    with page.expect_request(lookup, timeout=WAIT):
        page.get_by_test_id("choose-site").click()
    site_search = page.get_by_test_id("site-search")
    expect(site_search).to_be_visible()
    site_search.click(trial=True)
    shot(page, "06a-site-loading")
    before = site_search.bounding_box()
    delayed[0].continue_()
    bakery = page.get_by_role("button", name=re.compile("^Maple Street Bakery"))
    expect(page.get_by_test_id("more-sites")).to_be_visible(timeout=WAIT)
    after = site_search.bounding_box()
    assert abs(before["y"] - after["y"]) <= 1, (before, after)
    page.mouse.click(before["x"] + 25, before["y"] + before["height"] / 2)
    expect(site_search).to_be_focused()
    expect(bakery).to_have_count(0)
    page.get_by_test_id("more-sites").click()
    expect(bakery).to_be_visible(timeout=WAIT)
    site_search.fill("Not in the directory")
    page.get_by_role("button", name="Clear search", exact=True).click()
    expect(site_search).to_be_focused()
    expect(site_search).to_have_value("")
    site_search.fill("48 Maple")
    expect(page.get_by_test_id(re.compile("^site-[0-9a-f]{8}-"))).to_have_count(1, timeout=WAIT)
    expect(bakery).to_be_visible()
    shot(page, "06b-site-search")
    bakery.click()
    expect(page.get_by_test_id("site-chosen")).to_be_visible()
    step("cancel a retake without losing the previous scan, site or corrected serial")
    page.get_by_role("button", name="Retake photo", exact=True).click()
    page.get_by_test_id("camera-close").click(timeout=WAIT)
    expect(page.get_by_test_id("site-chosen")).to_contain_text("48 Maple Street")
    expect(serial).to_have_value(label_serial)
    expect(photo).to_be_visible()
    expect(matched).to_be_visible()
    page.get_by_test_id("site-chosen").scroll_into_view_if_needed()
    shot(page, "06e-retake-cancelled")

    step("interrupt a replacement scan and ignore a late result for the cancelled capture")
    held_scans = []
    read = "**/v1/assets/identify"
    page.route(read, lambda route: held_scans.append(route), times=1)
    page.get_by_role("button", name="Retake photo", exact=True).click()
    expect(shutter).to_be_enabled(timeout=WAIT)
    page.wait_for_function("document.querySelector('video')?.videoWidth > 0")
    with page.expect_request(read, timeout=WAIT) as started:
        shutter.click()
    assert started.value.post_data_json["site_id"]
    expect(page.get_by_text("Reading the nameplate…", exact=True)).to_be_visible(timeout=WAIT)
    page.get_by_role("button", name="Cancel", exact=True).click()
    expect(serial).to_have_value(label_serial, timeout=WAIT)
    expect(page.get_by_test_id("site-chosen")).to_contain_text("48 Maple Street")
    assert len(held_scans) == 1
    route = held_scans.pop()
    response = route.fetch()
    assert response.status == 200
    route.fulfill(response=response)
    # Give the aborted call a chance to deliver a stale update.
    page.wait_for_timeout(650)
    expect(serial).to_have_value(label_serial)
    expect(page.get_by_test_id("site-chosen")).to_contain_text("48 Maple Street")
    expect(photo).to_be_visible()
    # Keep the server waiting until the phone has shown the selected unit.
    held = []
    page.route("**/v1/sync", lambda route: held.append(route), times=1)
    with page.expect_request("**/v1/sync", timeout=WAIT):
        page.get_by_test_id("save-unit").click()
    expect(page.get_by_test_id("job-primary")).to_contain_text("View sync status", timeout=8000)
    expect(page.get_by_text("Maple Street Bakery", exact=True).filter(visible=True).first).to_be_visible()
    expect(page.get_by_text("48 Maple Street", exact=True).filter(visible=True)).to_be_visible()
    assert len(held) == 1
    recover_expired_nameplate(page, held.pop())
    expect(page.get_by_test_id("job-primary")).to_contain_text("Start diagnosis", timeout=WAIT)
    expect(page.get_by_test_id("job-primary")).to_be_enabled(timeout=WAIT)
    expect(page.get_by_role("button", name="Open in Maps, 48 Maple Street")).to_be_visible()
    shot(page, "07-job-with-unit")

    step("read the confirmed nameplate, recover an interrupted reply and keep it out of offline storage")
    page.get_by_role("button", name="Equipment", exact=True).click()
    label = page.get_by_role("button", name="View nameplate", exact=True)
    expect(label).to_be_visible(timeout=WAIT)
    unit = page.get_by_label("Unit information")
    expect(unit.get_by_text(label_serial, exact=True)).to_be_visible(timeout=WAIT)
    expect(unit.get_by_text("Aurora Comfort", exact=True)).to_be_visible()
    expect(unit.get_by_role("heading", name="AR-48TC", exact=True)).to_be_visible()
    shot(page, "07-unit-details")
    src = re.compile(re.escape(base) + r"/v1/assets/[^/]+/nameplate")
    page.route(src, lambda route: route.abort("connectionreset"), times=1)
    label.click()
    expect(page.get_by_role("button", name="Retry photo", exact=True)).to_be_visible(timeout=WAIT)
    shot(page, "07-unit-label-retry")
    reply = open_private_photo(page, page.get_by_role("button", name="Retry photo", exact=True), src)
    assert page.request.get(reply.url).status == 401
    assert reply.headers["content-type"] == "image/jpeg"
    # Chromium can report an empty DevTools body for a successful blob
    # download. Inspect the original viewer bytes without re-encoding them
    # or making a second authenticated request for the nameplate.
    nameplate = page.get_by_role("img", name="Nameplate", exact=True)
    expect(nameplate).to_be_visible(timeout=WAIT)
    original = nameplate.evaluate("""async img => {
        await img.decode();
        const url = new URL(img.currentSrc);
        if (url.protocol !== "blob:" || url.origin !== location.origin) {
            throw new Error("Expected the private nameplate preview");
        }
        const blob = await (await fetch(url)).blob();
        return new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(reader.result);
            reader.onerror = () => reject(reader.error);
            reader.readAsDataURL(blob);
        });
    }""")
    prefix, encoded = original.split(",", 1)
    assert prefix == "data:image/jpeg;base64"
    scan = Image.open(BytesIO(base64.b64decode(encoded, validate=True)))
    scan.load()
    assert scan.format == "JPEG" and not scan.getexif()
    expect(page.get_by_role("button", name="Fit photo", exact=True)).to_be_visible(timeout=WAIT)
    shot(page, "07-unit-nameplate")
    audit(page, "confirmed nameplate viewer")
    page.get_by_role("button", name="Close photo", exact=True).click()
    expect(label).to_be_visible(timeout=WAIT)
    context.set_offline(True)
    expect(page.get_by_text("Reconnect to view the nameplate.", exact=True)).to_be_visible(timeout=WAIT)
    expect(label).to_have_count(0)
    expect(unit.get_by_text(label_serial, exact=True)).to_be_visible()
    shot(page, "07-unit-saved")
    expect(page.get_by_role("img", name="Nameplate", exact=True)).to_have_count(0)
    context.set_offline(False)
    expect(label).to_be_visible(timeout=WAIT)
    page.get_by_role("button", name="Back to visit", exact=True).click()
    expect(page.get_by_test_id("job-primary")).to_be_visible(timeout=WAIT)

    page.go_back()

    step("refuse a repair saved for a different unit")
    token = page.evaluate("localStorage.getItem('dd.token')")
    path = f"/v1/jobs/{day['identify_job']}"
    try:
        api("POST", path + "/close", token, {
            "expected_asset_id": day["asset"],
            "fix_record": {"id": "01999724-7596-7707-8a20-fd53f31d57ab", "root_cause": "Filter",
                           "action": "Replaced filter", "accepted_brain_conclusion": False},
        })
    except urllib.error.HTTPError as error:
        assert error.code == 409, (error.code, error.read()[:256])
    else:
        raise AssertionError("attached the offline repair to the wrong unit")
    _, still_open = api("GET", path, token)
    assert still_open["status"] == "open" and still_open["asset_id"] != day["asset"]

    step("end a diagnosis offline, then start again after the change is confirmed")
    page.get_by_test_id(f"job-{day['diagnose_job']}").click()
    page.get_by_test_id("job-primary").click()

    # A rejection at the far end of a long form must be readable from the
    # pinned button. Keep the issue open for correction.
    issue = page.get_by_test_id("symptom")
    expect(issue).to_have_value(re.compile("fan does not spin"), timeout=WAIT)
    reported = issue.input_value()
    page.route("**/v1/sessions", lambda route: route.fulfill(
        status=400, json={"code": "validation", "detail": "Check the issue before starting."},
    ), times=1)
    page.get_by_test_id("start-session").click()
    expect(page.get_by_text("Check the issue before starting.", exact=True)).to_be_in_viewport(ratio=0.99, timeout=WAIT)
    expect(issue).to_have_value(reported)

    def stale_unit(route):
        change = route.request.post_data_json
        change["expected_asset_id"] = "01999724-7596-7707-8a20-fd53f31d5011"
        route.continue_(post_data=json.dumps(change))

    page.route("**/v1/sessions", stale_unit)
    page.get_by_test_id("start-session").click()
    expect(page.get_by_test_id("check-start-unit")).to_be_visible(timeout=WAIT)
    page.unroute("**/v1/sessions", stale_unit)
    page.get_by_test_id("check-start-unit").click()
    expect(page.get_by_test_id("job-primary")).to_contain_text("Start diagnosis", timeout=WAIT)
    page.get_by_test_id("job-primary").click()
    accepted = []
    starts = []

    def lose_start_reply(route):
        starts.append(route.request.post_data)
        if len(starts) == 1:
            return route.fulfill(status=429, headers={"Retry-After": "1"}, json={"code": "rate_limited"})
        result = route.fetch()
        if result.status == 429:
            return route.fulfill(response=result)
        assert result.status == 201, result.status
        accepted.append(result.json()["session"]["id"])
        route.abort("connectionreset")

    assert page.request.post(base + "/__e2e/assistant?down=1").ok
    page.route("**/v1/sessions", lose_start_reply)
    with page.expect_request("**/v1/sessions") as opening:
        page.get_by_test_id("start-session").click()
    stopped = page.get_by_test_id("assistant-stopped")
    expect(stopped).to_be_visible(timeout=WAIT)
    assert opening.value.post_data_json["expected_asset_id"] == day["asset"]
    assert 2 <= len(starts) <= 3 and len(set(starts)) == 1
    old_visit = page.url.split("/session/")[1].split("?")[0]
    assert accepted == [old_visit], (accepted, old_visit)
    page.unroute("**/v1/sessions")

    step("look up this unit’s fault code during an assistant outage and resume the visit")
    code = stopped.get_by_role("button", name=re.compile("^Fault code E7"))
    expect(code).to_be_visible(timeout=7000)
    shot(page, "07a-assistant-stopped")
    audit(page, "assistant unavailable")
    context.set_offline(True)
    code.click()
    expect(page.get_by_text("Showing page text offline.")).to_be_visible(timeout=WAIT)
    page.go_back()
    stopped.get_by_role("button", name="Search this manual", exact=True).click()
    expect(page.get_by_test_id("manual-model")).to_contain_text("Aurora Comfort AR-48", timeout=WAIT)
    page.get_by_test_id("library-search").fill("E7")
    expect(page.get_by_role("button", name=re.compile("^Fault code E7")).filter(visible=True)).to_be_visible(timeout=WAIT)
    page.go_back()
    context.set_offline(False)
    assert page.request.post(base + "/__e2e/assistant?down=0").ok
    page.get_by_test_id("retry").click()
    expect(page.get_by_test_id("step-title")).to_be_visible(timeout=WAIT)
    assert page.url.split("/session/")[1].split("?")[0] == old_visit
    retained_note = check_delayed_speech(page, context, old_visit)
    full_answer = check_long_answer(page, context)
    context.set_offline(True)
    page.get_by_test_id("session-menu").click()
    page.get_by_test_id("menu-abandon").click()
    page.get_by_test_id("abandon-other").click()
    page.get_by_test_id("abandon-submit").click()
    expect(page.get_by_test_id("job-primary")).to_contain_text("View sync status", timeout=WAIT)
    expect(page.get_by_text("Ending diagnosis", exact=True).first).to_be_visible()
    expect(page.get_by_text("Waiting to send", exact=True).first).to_be_visible()
    expect(page.get_by_role("alert").filter(has_text="saved on this phone")).to_have_count(0, timeout=300)
    back = page.get_by_role("button", name=re.compile("back", re.I)).first
    expect(back).to_be_in_viewport(ratio=1)
    shot(page, "07b-ending-diagnosis")
    back.click()
    expect(page.get_by_test_id(f"job-{day['diagnose_job']}")).to_contain_text("Ending diagnosis", timeout=WAIT)
    expect(page.get_by_test_id(f"resume-{day['diagnose_job']}")).to_have_count(0)
    # The acknowledgement may be the last successful response before the
    # phone leaves coverage. Block a later log read from masking any loss.
    old_log = f"**/v1/sessions/{old_visit}"
    page.route(old_log, lambda route: route.abort("connectionreset"))
    context.set_offline(False)
    page.get_by_role("tab", name="Profile").click()
    expect(page.get_by_text("Everything synced")).to_be_visible(timeout=WAIT)
    token = page.evaluate("localStorage.getItem('dd.token')")
    _, abandoned = api("GET", f"/v1/sessions/{old_visit}", token)
    assert abandoned["status"] == "abandoned"
    events = abandoned["events"]
    assert sum(e["kind"] == "audio" for e in events) == 1
    answers = [e["payload"] for e in events if e["kind"] == "answer"]
    assert len(answers) == 2 and answers[0]["choice"] == "Could not check" and answers[1]["text"] == full_answer
    assert [e["payload"]["text"] for e in events if e["kind"] == "note"] == [retained_note]
    assert abandoned["equipment_at_start"]["id"] == day["asset"]
    assert sum(item["kind"] == "abandoned" for item in abandoned["events"]) == 1
    page.get_by_role("tab", name="Day").click()

    step("read the confirmed ending offline without another visit download")
    page.get_by_test_id(f"job-{day['diagnose_job']}").click()
    log_button = page.get_by_role("button", name=re.compile("^View visit log"))
    expect(log_button).to_contain_text("Something else", timeout=WAIT)
    context.set_offline(True)
    expect(page.get_by_test_id("job-primary")).to_contain_text("Diagnosis needs a connection", timeout=WAIT)
    log_button.click()
    expect(page.get_by_test_id("visit-issue")).to_contain_text("AC2291047", timeout=WAIT)
    expect(page.get_by_test_id("visit-notes").get_by_text("Something else", exact=True)).to_have_count(1)
    expect(page.get_by_test_id("correct-last")).to_have_count(0)
    expect(page.get_by_test_id("take-photo")).to_have_count(0)
    shot(page, "07c-ended-log")
    audit(page, "ended visit log")
    page.get_by_role("button", name="Close sheet", exact=True).click()
    expect(log_button).to_be_visible(timeout=WAIT)
    page.unroute(old_log)
    context.set_offline(False)

    step("diagnose the fan that will not spin")
    expect(page.get_by_test_id("job-primary")).to_contain_text("Start diagnosis", timeout=WAIT)
    shot(page, "08-job-ready")
    page.get_by_test_id("job-primary").click()
    expect(page.get_by_test_id("symptom")).to_have_value(re.compile("fan does not spin"), timeout=WAIT)
    expect(page.get_by_test_id("symptom")).to_be_in_viewport(ratio=0.97)
    shot(page, "09-start")
    audit(page, "start diagnosis")
    confirmed_issue = page.get_by_test_id("symptom").input_value() + " Worse after lunch."
    page.get_by_test_id("symptom").fill(confirmed_issue)
    close_delayed_camera(page)
    attach_issue_photos(page)
    step("keep the edited issue and both photos after Back")
    page.get_by_role("button", name="Back", exact=True).filter(visible=True).click()
    expect(page.get_by_text("Discard changes to this issue?", exact=True)).to_be_visible()
    shot(page, "09-keep-issue")
    page.get_by_role("button", name="Keep editing", exact=True).click()
    expect(page.get_by_test_id("symptom")).to_have_value(confirmed_issue)
    expect(page.get_by_role("button", name=re.compile("^Remove photo"))).to_have_count(2)
    step("stop a delayed upload and retry with both original photos")
    upload_url = base + "/v1/uploads"
    held = []
    page.route(upload_url, lambda route: held.append(route), times=1)
    with page.expect_request(upload_url, timeout=WAIT) as sending:
        page.get_by_test_id("start-session").click()
    expect(page.get_by_text("Sending photo 1 of 2", exact=True)).to_be_visible()
    stop = page.get_by_role("button", name="Stop sending photos", exact=True)
    expect(stop).to_be_in_viewport(ratio=0.99)
    shot(page, "09a-sending")
    assert len(held) == 1 and held[0].request == sending.value
    try:
        # Stop must cancel the real browser request before the test releases it.
        with page.expect_event("requestfailed", predicate=lambda request: request == sending.value,
                               timeout=WAIT) as stopped:
            stop.click()
        assert stopped.value.failure == "net::ERR_ABORTED", stopped.value.failure
    finally:
        # A canceled fetch still leaves Playwright waiting for a route decision.
        held.pop().abort("aborted")
    expect(page.get_by_test_id("symptom")).to_have_value(confirmed_issue)
    expect(page.get_by_role("button", name=re.compile("^Remove photo"))).to_have_count(2)
    expect(page.get_by_test_id("start-session")).to_be_enabled()
    page.route(upload_url, lambda route: route.fulfill(
        status=429, headers={"Retry-After": "1"}, json={"code": "rate_limited"},
    ), times=1)
    # Both files arrive before the identity limiter refuses the diagnosis.
    # A new tap should name the same two uploads in the same order.
    page.route("**/v1/sessions", lambda route: route.fulfill(
        status=429, headers={"Retry-After": "2"}, json={"code": "rate_limited"},
    ), times=1)
    start = page.get_by_test_id("start-session")
    with page.expect_request("**/v1/sessions", timeout=WAIT) as first:
        start.click()
    keys = first.value.post_data_json["photo_keys"]
    assert len(keys) == len(set(keys)) == 2
    expect(start).to_be_disabled(timeout=WAIT)
    expect(start).to_contain_text("Try again in ")
    expect(page.get_by_test_id("symptom")).to_have_value(confirmed_issue)
    expect(start).to_be_enabled(timeout=WAIT)
    with page.expect_request("**/v1/sessions", timeout=WAIT) as repeated:
        start.click()
    assert repeated.value.post_data_json["photo_keys"] == keys
    page.wait_for_timeout(500)
    shot(page, "10-thinking")
    expect(page.get_by_test_id("step-title")).to_contain_text("Measure the fan side", timeout=WAIT)
    session_url = page.url
    expect(page.get_by_role("heading", name="Harbor View Dental", exact=True)).to_be_visible()
    expect(page.get_by_role("button", name="More actions", exact=True)).to_be_visible()
    check_visit_photos(page, context, confirmed_issue)
    step("keep a team viewer out of another technician's active tools and close form")
    team = context.browser.new_context(viewport=page.viewport_size, is_mobile=True, has_touch=True)
    try:
        viewer = team.new_page()
        viewer.goto(base + "/")
        viewer.get_by_test_id("email").fill("dispatch@example.test")
        viewer.get_by_test_id("send-code").click()
        expect(viewer.get_by_test_id("code")).to_be_editable(timeout=WAIT)
        viewer.get_by_test_id("code").fill(sign_in_code("dispatch@example.test"))
        expect(viewer.get_by_role("tab", name="Profile")).to_be_visible(timeout=WAIT)
        dispatcher = viewer.evaluate("localStorage.getItem('dd.token')")
        check_manual_upload_link(viewer, team)
        for suffix in ("", "/close?manual=1"):
            viewer.goto(session_url.split("?")[0] + suffix)
            expect(viewer.get_by_test_id("record-unavailable")).to_contain_text("assigned to another technician", timeout=WAIT)
            expect(viewer.get_by_test_id("submit-fix")).to_have_count(0)
            expect(viewer.get_by_test_id("session-menu")).to_have_count(0)
    finally:
        team.close()
    resume_live_day(page, session_url)
    resume = page.get_by_test_id(f"resume-{day['diagnose_job']}")
    expect(resume).to_be_visible(timeout=WAIT)
    preview = page.get_by_test_id("visit-preview")
    expect(preview).to_contain_text("Measure the fan side", timeout=WAIT)
    expect(page.get_by_test_id("safety")).to_be_visible(timeout=WAIT)
    assert page.get_by_test_id("safety").bounding_box()["y"] < preview.bounding_box()["y"]
    expect(resume).to_be_in_viewport(ratio=0.99)
    unit = page.get_by_role("button", name=re.compile("^Job details for Harbor View Dental"))
    expect(unit).to_contain_text("AR-48TC · S/N AC2291047")
    expect(unit).to_have_accessible_name(re.compile("Aurora Comfort AR-48TC.*Serial number AC2291047.*1200 Harbor Way"))
    shot(page, "10b-active-visit")
    audit(page, "active visit")
    context.set_offline(True)
    saved = page.get_by_text("Saved here", exact=True)
    expect(saved).to_be_visible(timeout=WAIT)
    expect(page.get_by_text("Offline", exact=True).filter(visible=True)).to_have_count(1)
    expect(page.get_by_text("Safety first", exact=True).filter(visible=True)).to_be_in_viewport(ratio=0.99)
    expect(resume).to_be_in_viewport(ratio=0.99)
    shot(page, "10c-day-offline")
    audit(page, "offline active visit")
    step("read the earlier diagnosis offline while the replacement visit is active")
    unit.click()
    expect(page.get_by_test_id("job-primary")).to_contain_text("Resume diagnosis", timeout=WAIT)
    earlier_log = page.get_by_role("button", name=re.compile("^Earlier visit log, Something else"))
    earlier_log.click(timeout=WAIT)
    expect(page.get_by_test_id("visit-notes").get_by_text("Something else", exact=True)).to_be_visible(timeout=WAIT)
    expect(page.get_by_test_id("visit-issue")).to_contain_text("AC2291047")
    expect(page.get_by_test_id("correct-last")).to_have_count(0)
    shot(page, "10d-earlier-visit")
    audit(page, "earlier log during active diagnosis")
    page.get_by_role("button", name="Close sheet", exact=True).click()
    expect(earlier_log).to_be_visible()
    page.get_by_role("button", name="Back", exact=True).filter(visible=True).click()
    expect(resume).to_be_visible(timeout=WAIT)
    context.set_offline(False)
    expect(saved).to_have_count(0, timeout=WAIT)
    resume.click()
    expect(page).to_have_url(session_url)
    expect(page.get_by_test_id("step-title")).to_be_visible(timeout=WAIT)
    expect(page.get_by_test_id("tool-type")).to_have_count(0)
    unit = page.get_by_text("AR-48TC · S/N AC2291047", exact=True).filter(visible=True)
    expect(unit).to_be_in_viewport(ratio=0.99)
    expect(unit).to_have_attribute("aria-label", "Aurora Comfort AR-48TC. Serial number AC2291047")
    page.get_by_test_id("session-menu").click()
    expect(page.get_by_test_id("menu-note")).to_be_visible()
    expect(page.get_by_test_id("menu-type")).to_have_count(0)
    # A visible sheet must already own Escape, even on its first frame.
    page.keyboard.press("Escape")
    expect(page.get_by_test_id("menu-note")).to_have_count(0)
    shot(page, "11-step-test")
    audit(page, "test step")
    page.get_by_test_id("hypothesis-pill").click()
    expect(page.get_by_text("What it might be")).to_be_visible(timeout=WAIT)
    shot(page, "11b-hypotheses")
    audit(page, "hypotheses sheet")
    page.get_by_role("button", name="Close sheet", exact=True).click()
    expect(page.get_by_text("What it might be")).to_have_count(0, timeout=WAIT)
    enter_reading = page.get_by_test_id("enter-reading")
    check_coverage_change(page, context, "11c-connection", enter_reading)
    enter_reading.click()
    expect(page.get_by_test_id("reading-sheet")).to_be_visible(timeout=WAIT)
    page.keyboard.press("Escape")
    expect(page.get_by_test_id("reading-sheet")).to_have_count(0)
    enter_reading.click()
    expect(page.get_by_test_id("reading-sheet")).to_contain_text("Measure the fan side of the run capacitor")
    expect(page.get_by_test_id("reading-value")).to_have_text("—")
    expect(page.get_by_test_id("record-reading")).to_be_disabled()
    # Compare all the key positions after the screen settles.
    wait_for_motion(page)
    # The readout and every row are usable together on a 320 × 568 phone.
    expect(page.get_by_test_id("key-sign")).to_be_in_viewport(ratio=1)
    expect(page.get_by_test_id("reading-value")).to_be_in_viewport(ratio=1)
    # Use layout sizes to avoid subpixel rounding of a 64-point key.
    keys = page.get_by_test_id(re.compile(r"^key-([0-9.]|sign)$")).evaluate_all(
        """keys => keys.map(key => {
            const {x, y} = key.getBoundingClientRect();
            return {x, y, height: key.offsetHeight, width: key.offsetWidth};
        })"""
    )
    assert len(keys) == 12
    for start in (0, 3, 6, 9):
        a, b, c = keys[start:start + 3]
        assert abs(a["y"] - b["y"]) < 1 and abs(a["y"] - c["y"]) < 1, (a, b, c)
        assert a["x"] < b["x"] < c["x"]
        assert all(min(key["height"], key["width"]) >= 64 for key in (a, b, c)), (a, b, c)
    # Help is read-only. A confirmation belongs only to the exact reading.
    decimal = page.get_by_test_id("key-.")
    # offsetTop ignores the opening animation and press feedback.
    key_top = "el => {let y = 0; for (; el; el = el.offsetParent) y += el.offsetTop; return y;}"
    top = decimal.evaluate(key_top)
    for key in "1600":
        page.get_by_test_id(f"key-{key}").click()
        # New range information and warnings must not move the next key
        # under the technician's finger while they type a measurement.
        now = decimal.evaluate(key_top)
        assert abs(now - top) <= 1, ("keypad moved", top, now)
    expect(page.get_by_test_id("record-reading")).to_have_count(0)
    unusual = page.get_by_test_id("confirm-out-of-range")
    page.get_by_role("button", name="Check unusual value").click()
    expect(unusual).to_be_in_viewport(ratio=1)
    expect(unusual).to_contain_text("1600 µF")
    expect(unusual).not_to_be_checked()
    shot(page, "11c-unusual")
    unusual.click()
    expect(unusual).to_be_checked()
    expect(page.get_by_test_id("record-reading")).to_be_enabled()
    page.get_by_role("button", name="Reading help", exact=True).click()
    expect(page.get_by_test_id("key-back")).to_have_count(0)
    page.get_by_role("button", name="Close reading help").click()
    expect(page.get_by_test_id("record-reading")).to_be_enabled()
    page.get_by_test_id("key-back").click()
    page.get_by_test_id("key-0").click()
    expect(unusual).not_to_be_checked()
    expect(page.get_by_test_id("record-reading")).to_have_count(0)
    for _ in "1600":
        page.get_by_test_id("key-back").click()
    # Exercise nine digits, a sign and a decimal point on the narrow phone.
    for key in ("sign", ".", *"00001234"):
        page.get_by_test_id(f"key-{key}").click()
    readout = page.get_by_test_id("reading-value")
    expect(readout).to_have_text("-0.00001234")
    expect(readout).to_be_in_viewport(ratio=1)
    assert readout.evaluate("el => el.scrollWidth <= el.clientWidth + 1"), "reading clipped"
    expect(page.get_by_test_id("record-reading")).to_contain_text("-0.00001234")
    expect(page.get_by_test_id("record-reading")).to_be_disabled()
    # Do not let an excess digit turn a long entry into a shorter result.
    for key in "5678901":
        page.get_by_test_id(f"key-{key}").click()
    excess = "-0.000012345678901"
    expect(readout).to_have_text(excess)
    expect(page.get_by_test_id("record-reading")).to_contain_text("Use up to 15 digits")
    expect(page.get_by_test_id("record-reading")).to_be_disabled()
    page.get_by_role("button", name="Back to diagnosis", exact=True).click()
    instrument = page.get_by_test_id("instrument-value")
    expect(instrument).to_have_text(excess)
    assert instrument.evaluate("el => el.scrollWidth <= el.clientWidth + 1"), "long draft clipped"
    expect(page.get_by_test_id("record-instrument")).to_have_count(0)
    page.get_by_test_id("enter-reading").click()
    expect(readout).to_have_text(excess)
    for _ in excess:
        page.get_by_test_id("key-back").click()
    for key in ("2", ".", "1"):
        page.get_by_test_id(f"key-{key}").click()
    expect(page.get_by_test_id("key-.")).to_be_in_viewport(ratio=1)
    expect(readout).to_be_in_viewport(ratio=1)
    page.get_by_role("button", name="Other unit").click()
    page.get_by_test_id("unit-VAC").click()
    expect(page.get_by_test_id("record-reading")).to_be_disabled()
    page.get_by_role("button", name="Back to diagnosis", exact=True).click()
    expect(page.get_by_test_id("record-instrument")).to_be_disabled()
    page.get_by_test_id("enter-reading").click()
    page.get_by_test_id("unit-uF").click()
    expect(page.get_by_test_id("record-reading")).to_be_enabled()
    page.get_by_role("button", name="Reading help", exact=True).click()
    sheet = page.get_by_test_id("reading-sheet")
    expect(sheet.get_by_test_id("safety")).to_be_in_viewport()
    expect(sheet.get_by_test_id("key-1")).to_have_count(0)
    expect(sheet.get_by_test_id("record-reading")).to_have_count(0)
    expect(sheet.get_by_role("button", name="Back to keypad", exact=True)).to_be_in_viewport(ratio=1)
    shot(page, "11c-reading-help")
    audit(page, "reading help")
    page.get_by_test_id("reading-source-0").click()
    expect(page.get_by_test_id("page-tab")).to_be_visible(timeout=WAIT)
    manual = next(p for p in day["pages"] if p["number"] == 4)
    expect(page).to_have_url(base + "/page/" + manual["id"])
    page.go_back()
    expect(page.get_by_test_id("reading-value")).to_have_text("2.1", timeout=WAIT)
    # Going back from the source must restore the whole readout, even on a short phone.
    expect(page.get_by_test_id("reading-value")).to_be_in_viewport(ratio=1)
    sheet.get_by_role("button", name="Back to keypad", exact=True).click()
    expect(page.get_by_test_id("key-sign")).to_be_in_viewport(ratio=1)
    expect(page.get_by_test_id("record-reading")).to_contain_text("2.1 µF")
    shot(page, "12-reading")
    audit(page, "reading sheet")
    page.get_by_role("button", name="Back to diagnosis", exact=True).click()
    expect(page.get_by_test_id("instrument-value")).to_have_text("2.1", timeout=WAIT)
    expect(page.get_by_text("Draft saved", exact=True)).to_be_visible(timeout=WAIT)
    expect(page.get_by_test_id("visit-connection")).to_contain_text("Online", timeout=WAIT)
    comparison = page.get_by_text("2.6 µF below range", exact=True)
    expect(comparison).to_be_visible()
    expect(comparison).to_have_accessible_name("2.6 µF below the expected range")
    expect(page.get_by_test_id("record-instrument")).to_contain_text("2.1 µF")
    value_box = instrument.bounding_box()
    assert value_box["y"] + value_box["height"] <= comparison.bounding_box()["y"] + 1
    shot(page, "12b-instrument")

    # Deliver the presses in a single JS turn, as on a busy phone. Do not
    # allow either a lost increment or a submission of the old readout.
    page.get_by_test_id("reading-plus").evaluate("""el => {
        el.click()
        el.click()
        el.click()
        document.querySelector('[data-testid="record-instrument"]').click()
    }""")
    expect(instrument).to_have_text("5.1")
    expect(page.get_by_test_id("record-instrument")).to_contain_text("5.1 µF")
    page.get_by_test_id("reading-minus").evaluate("el => { el.click(); el.click(); el.click() }")
    expect(instrument).to_have_text("2.1")
    expect(page.get_by_text("Draft saved", exact=True)).to_be_visible(timeout=WAIT)
    edit_from_sync(page)
    page.goto(base + "/")
    draft = page.get_by_role("button", name="Edit draft reading")
    expect(draft).to_contain_text("2.1", timeout=WAIT)
    expect(draft).to_have_accessible_name(re.compile(r"Edit draft reading.*2[.]1 µF.*below the expected range.*Measure the fan side"))
    expect(page.get_by_test_id(f"job-{day['diagnose_job']}")).to_contain_text("View sync", timeout=WAIT)
    shot(page, "12c-draft-day")
    resume_local_reading(page, context)
    step("warn before deleting an unsubmitted draft")
    page.get_by_test_id("sign-out").click()
    expect(page.get_by_test_id("confirm-sign-out")).to_have_text("Delete and sign out")
    expect(page.get_by_role("heading", name="Delete 1 draft?", exact=True)).to_be_in_viewport(ratio=0.99)
    expect(page.get_by_text("1 unsent draft", exact=True)).to_be_visible()
    shot(page, "12d-draft-sign-out")
    page.get_by_role("button", name="Stay signed in").click()
    page.get_by_role("tab", name="Day").click()
    draft.click()
    expect(page.get_by_test_id("reading-value")).to_have_text("2.1", timeout=WAIT)
    step("correct a saved reading twice before it has a server sequence")
    context.set_offline(True)
    page.get_by_test_id("record-reading").click()
    queued = page.get_by_test_id("queued-answer")
    expect(queued).to_contain_text("2.1", timeout=WAIT)
    queued.get_by_role("button", name="Check connection", exact=True).click()
    expect(page.get_by_text("Still offline. Check Wi-Fi or mobile data.", exact=True)).to_be_visible()
    expect(queued).to_contain_text("2.1")
    for direction, corrected in [("Increase", "3.1"), ("Decrease", "2.1")]:
        page.get_by_test_id("session-history").click()
        page.get_by_test_id("step-history").get_by_test_id("correct-last").click()
        expect(page.get_by_test_id("save-correction")).to_be_disabled()
        page.get_by_test_id("enter-correction").click()
        expect(page.get_by_test_id("record-reading")).to_be_disabled()
        page.get_by_role("button", name="Back to diagnosis", exact=True).click()
        page.get_by_role("button", name=f"{direction} corrected reading").click()
        expect(page.get_by_test_id("save-correction")).to_contain_text(corrected)
        if direction == "Increase":
            shot(page, "12e-correction")
            audit(page, "correct reading")
        page.get_by_test_id("save-correction").click()
        expect(queued).to_contain_text(corrected, timeout=WAIT)
    shot(page, "12f-queued")
    context.set_offline(False)
    expect(page.get_by_test_id("step-title")).to_contain_text("spin freely", timeout=WAIT)
    expect(page.get_by_test_id("tool-type")).to_be_visible()
    warning = page.get_by_test_id("step-card").get_by_test_id("safety")
    expect(warning).to_be_in_viewport()
    expect(warning.get_by_text("Safety first", exact=True)).to_be_in_viewport(ratio=0.99)
    shot(page, "13-step-ask")
    step("keep answer targets in place when coverage changes")
    correct = page.get_by_test_id("correct-last")
    answer = page.get_by_test_id("choice-Spins freely")
    check_coverage_change(page, context, "13a-connection", correct, answer)
    step("review a newer result from another phone before sending a correction")
    page.get_by_test_id("correct-last").click()
    page.get_by_role("button", name="Increase corrected reading").click()
    expect(page.get_by_test_id("save-correction")).to_contain_text("3.1")
    # Looking up the recorded value must not open a second editor or
    # replace the proposed value when the technician closes the log.
    expect(page.get_by_test_id("session-menu")).to_have_count(0)
    page.get_by_test_id("session-history").click()
    history = page.get_by_test_id("step-history")
    expect(history).to_contain_text("2.1 µF")
    expect(history.get_by_test_id("correct-last")).to_have_count(0)
    page.get_by_role("button", name="Close sheet", exact=True).click()
    expect(page.get_by_test_id("save-correction")).to_contain_text("3.1")
    change_reading_on_second_phone(page, context, day["diagnose_job"])
    conflict = page.get_by_test_id("correction-conflict")
    expect(conflict).to_contain_text("4.1 µF", timeout=WAIT)
    expect(conflict).to_contain_text("3.1 µF")
    expect(page.get_by_test_id("save-correction")).to_have_count(0)
    expect(page.get_by_test_id("visit-connection")).to_contain_text("Online", timeout=WAIT)
    expect(page.get_by_test_id("session-menu")).to_have_count(0)
    shot(page, "13-correction-conflict")
    audit(page, "correction conflict")
    page.get_by_role("button", name="Review latest check").click()
    expect(page.get_by_text("4.1 µF saved", exact=True)).to_be_visible(timeout=WAIT)
    expect(page.get_by_test_id("visit-connection")).to_contain_text("Synced", timeout=WAIT)
    expect(page.get_by_test_id("session-menu")).to_be_visible()
    step("correct after the follow-up appears and answer the outstanding check")
    page.get_by_test_id("correct-last").click()
    expect(page.get_by_test_id("save-correction")).to_be_disabled()
    page.get_by_role("button", name="Decrease corrected reading").click()
    expect(page.get_by_test_id("save-correction")).to_contain_text("3.1")
    page.get_by_role("button", name="Increase corrected reading").evaluate("""el => {
        el.click()
        el.click()
        document.querySelector('[data-testid="save-correction"]').click()
    }""")
    expect(page.get_by_test_id("save-correction")).to_contain_text("5.1 µF")
    page.get_by_role("button", name="Decrease corrected reading").evaluate("el => { el.click(); el.click() }")
    expect(page.get_by_test_id("save-correction")).to_contain_text("3.1 µF")
    page.get_by_test_id("save-correction").click()
    expect(page.get_by_text("3.1 µF saved", exact=True)).to_be_visible(timeout=WAIT)
    expect(page.get_by_test_id("step-title")).to_contain_text("spin freely")
    expect(page.get_by_test_id("conclusion")).to_have_count(0)
    shot(page, "13b-ask-after-correction")
    notes = add_observations(page, context)
    page.get_by_test_id("choice-Spins freely").click()
    expect(page.get_by_test_id("conclusion")).to_be_visible(timeout=WAIT)
    expect(page.get_by_test_id("conclusion-cause")).to_contain_text("3.1")
    expect(page.get_by_test_id("conclusion").get_by_text("Safety first", exact=True)).to_be_in_viewport(ratio=0.99)
    page.get_by_test_id("session-history").click()
    page.get_by_test_id("step-history").get_by_test_id("correct-last").click()
    corrected_answer = page.get_by_label("Corrected answer", exact=True)
    expect(corrected_answer).to_have_value("Spins freely")
    send_correction = page.get_by_role("button", name="Send correction", exact=True)
    expect(send_correction).to_be_disabled()
    corrected_answer.fill("Fan did not move")
    expect(send_correction).to_be_enabled()
    corrected_answer.fill("Spins freely  ")
    expect(send_correction).to_be_disabled()
    # Allow the log's closing transition to finish before dismissing the editor.
    close = page.get_by_role("button", name="Close sheet", exact=True)
    expect(close).to_have_count(1)
    close.click()
    expect(send_correction).to_have_count(0)
    shot(page, "14-conclusion")
    assert page.get_by_test_id("reject-conclusion").evaluate("el => el.offsetHeight >= 48 && el.offsetWidth >= 48")
    audit(page, "conclusion")
    step("open the manual from the suggested repair and return to its details")
    conclusion = page.get_by_test_id("conclusion")
    conclusion.get_by_role("button", name="Your answer, Spins freely").click()
    expect(page.get_by_test_id("step-history")).to_contain_text("Spins freely")
    close.click()
    details = conclusion.get_by_role("button", name="Suggested cause details", exact=True)
    expect(details).to_contain_text("Details")
    details.click()
    repair = page.get_by_test_id("suggested-repair")
    expect(repair.get_by_text("Safety first", exact=True)).to_be_in_viewport(ratio=0.99)
    expect(repair.get_by_text("Replace the 45/5", exact=False)).to_be_visible()
    shot(page, "14-repair")
    audit(page, "suggested repair")
    part = repair.get_by_text("CAP-4505", exact=True)
    expect(part).to_be_visible()
    assert part.evaluate("el => getComputedStyle(el).userSelect === 'text'")
    copy_part = repair.get_by_role("button", name="Copy part number CAP-4505", exact=True)
    copy_part.click()
    expect(copy_part).to_be_in_viewport(ratio=0.98)
    expect(repair.get_by_text("Part number copied", exact=True)).to_be_in_viewport(ratio=0.98)
    assert page.evaluate("navigator.clipboard.readText()") == "CAP-4505"
    shot(page, "14-part-number")
    page.get_by_role("button", name="AR-48 Service Manual p.4", exact=True).click()
    expect(page).to_have_url(base + "/page/" + manual["id"])
    expect(close).to_have_count(0)
    page.get_by_test_id("page-tab").click()
    shot(page, "14-source")
    page.go_back()
    expect(part).to_be_visible(timeout=WAIT)
    close.click()
    expect(page.get_by_test_id("accept-conclusion")).to_have_accessible_name("Accept & review")

    token = page.evaluate("localStorage.getItem('dd.token')")
    _, diagnosed = api("GET", f"/v1/jobs/{day['diagnose_job']}", token)
    session_id = diagnosed["session"]["id"]
    _, diagnosis = api("GET", f"/v1/sessions/{session_id}", token)
    assert not any(e["kind"] in {"conclusion_accepted", "conclusion_rejected"} for e in diagnosis["events"])
    assert [e["payload"]["text"] for e in diagnosis["events"] if e["kind"] == "note"] == notes
    feedback = [e["payload"] for e in diagnosis["events"] if e["kind"] == "feedback"]
    assert len(feedback) == 1 and not feedback[0]["request_alternative"], feedback
    reading_event = next(e for e in diagnosis["events"] if e["kind"] == "reading")
    changes = [e for e in diagnosis["events"] if e["kind"] == "correction"]
    corrections = [e["payload"] for e in changes]
    assert [c["corrects_seq"] for c in corrections] == [reading_event["seq"]] * 4, corrections
    assert [c["expected_result_seq"] for c in corrections] == [e["seq"] for e in [reading_event, *changes[:-1]]]
    assert [c["replacement"]["quantity"]["value"] for c in corrections] == [3.1, 2.1, 4.1, 3.1], corrections
    check_stale_conclusion(token, session_id, 2)

    step("check the saved job against the latest conclusion and return offline")
    context.set_offline(True)
    expect(page.get_by_test_id("visit-connection")).to_contain_text("Offline", timeout=WAIT)
    page.get_by_test_id("session-menu").click()
    page.get_by_role("button", name="View job", exact=True).click()
    review = page.get_by_test_id("job-primary").filter(visible=True)
    expect(review).to_have_accessible_name("Review conclusion", timeout=WAIT)
    expect(page.get_by_text("Ready to close out", exact=True).filter(visible=True)).to_be_visible()
    steps = sum(e["kind"] == "step_card" for e in diagnosis["events"])
    expect(page.get_by_text(f"{steps} steps ·", exact=False).filter(visible=True)).to_be_visible()
    shot(page, "14a-saved-job")
    page.go_back()
    expect(conclusion).to_be_visible(timeout=WAIT)
    context.set_offline(False)

    step("review the same conclusion offline from both tabs and the jobs list")
    page.goto(base + "/")
    resume_report = page.get_by_test_id(f"resume-{day['diagnose_job']}")
    expect(resume_report).to_contain_text("Review conclusion", timeout=WAIT)
    context.set_offline(True)
    expect(page.get_by_text("Saved here", exact=True)).to_be_visible(timeout=WAIT)
    for destination in ("Profile", "Library"):
        page.get_by_role("tab", name=destination).click()
        shortcut = page.get_by_test_id("visit-shortcut").filter(visible=True)
        expect(shortcut).to_have_accessible_name("Review conclusion for Harbor View Dental")
        expect(shortcut).to_contain_text("Review conclusion")
        if destination == "Library":
            cover = page.get_by_role("button", name="Open AR-48 Service Manual", exact=True)
            expect(cover).to_be_in_viewport(ratio=0.98, timeout=WAIT)
            expect(shortcut).to_be_in_viewport(ratio=0.98)
            shot(page, "14b-offline-library")
            page.get_by_role("button", name="View saved pages", exact=True).click()
            back = page.get_by_role("button", name="Back to library", exact=True)
            expect(back).to_be_visible()
            saved_page = page.get_by_role("button", name=re.compile("^Specifications, page 1(, AR-48 Service Manual)?$"))
            expect(saved_page).to_be_in_viewport(ratio=0.98, timeout=WAIT)
            saved_page.click()
            expect(page.get_by_text("Showing page text offline.")).to_be_visible(timeout=WAIT)
            page.go_back()
            back.click()
        shortcut.click()
        expect(conclusion).to_be_visible(timeout=WAIT)
        page.go_back()
        expect(shortcut).to_be_visible()
    page.get_by_role("tab", name="Day").click()
    page.get_by_role("button", name="View all jobs").click()
    page.get_by_role("button", name="Review conclusion", exact=True).click()
    expect(conclusion).to_be_visible(timeout=WAIT)
    context.set_offline(False)

    step("resume a manual draft without accepting the suggested cause")
    page.get_by_test_id("other-finding").click()
    page.get_by_role("button", name="Write what I found", exact=True).click()
    # Loading the diagnosis can include a retry after reconnecting. Wait
    # for this unit's form before checking the initial and restored values.
    unit = page.get_by_text("S/N AC2291047", exact=True).filter(visible=True)
    expect(unit).to_be_visible(timeout=WAIT)
    cause = page.get_by_test_id("fix-root-cause").filter(visible=True)
    expect(cause).to_have_value("")
    check_job_identity(page)
    cause.click()
    expect(cause).to_be_focused()
    cause.fill("Found a loose terminal")
    expect(page.get_by_test_id("repair-draft-status")).to_contain_text("Draft saved")
    page.go_back()
    context.set_offline(True)
    page.get_by_role("button", name="Resume repair draft", exact=True).filter(visible=True).click()
    expect(unit).to_be_visible(timeout=WAIT)
    expect(cause).to_have_value("Found a loose terminal")
    page.go_back()
    context.set_offline(False)
    expect(page.get_by_test_id("accept-conclusion")).to_have_accessible_name("Accept & review")
    _, unchanged = api("GET", f"/v1/sessions/{session_id}", token)
    assert not any(e["kind"] == "conclusion_accepted" for e in unchanged["events"])

    step("review a saved conclusion while the server is unable to accept it")
    drafts = []

    def watch_draft(request):
        if request.url.endswith("/fix-draft"):
            drafts.append(request.url)

    page.on("request", watch_draft)
    held = []
    page.route("**/v1/sync", lambda route: held.append(route), times=1)
    accept_pending(page, held)
    expect(page.get_by_text("Your repair draft is saved", exact=True)).to_be_visible(timeout=6000)
    expect(page.get_by_text("Found a loose terminal", exact=True)).to_be_visible()
    shot(page, "14a-manual-draft")
    audit(page, "choose a repair draft")
    replace = page.get_by_role("button", name="Start from suggestion", exact=True)
    replace.click()
    page.get_by_role("button", name="Keep draft", exact=True).click()
    expect(page.get_by_text("Found a loose terminal", exact=True)).to_be_visible()
    replace.click()
    page.get_by_role("button", name="Discard draft", exact=True).click()
    expect(cause).to_be_visible(timeout=6000)
    _, server_visit = api("GET", f"/v1/sessions/{session_id}", token)
    assert not any(e["kind"] == "conclusion_accepted" for e in server_visit["events"])
    assert not drafts, "requested a server draft before the server had the accepted conclusion"
    expect(cause).to_have_value(re.compile("capacitor"))
    work = page.get_by_test_id("fix-action")
    expect(work).to_have_value("")
    page.get_by_test_id("submit-fix").click()
    expect(work).to_be_focused()
    expect(page.get_by_test_id("fix-verification")).to_have_value("")
    for field in (cause, work):
        assert field.evaluate("el => el.clientHeight + 1 >= el.scrollHeight"), "suggested repair text is clipped"
    shot(page, "14b-pending-conclusion")
    work.fill("Checked the fan and wiring. " * 60)
    expect(work).to_be_focused()
    assert work.evaluate("el => el.scrollHeight > el.clientHeight && el.clientHeight <= 180")
    work.fill("Inspected the terminals before replacing CAP-4505")
    assert work.evaluate("el => el.clientHeight + 1 >= el.scrollHeight"), "shorter repair still needs scrolling"
    expect(page.get_by_test_id("repair-draft-status")).to_contain_text("Draft saved")
    assert len(held) == 1
    original = held[0].request.post_data_json
    [change] = original["mutations"]
    assert change["path"] == f"/v1/sessions/{session_id}/conclusion"
    event_id = change["body"]["event_id"]
    committed = []

    def lose_acceptance_reply(route):
        # The server commits the decision, but the phone never gets the receipt.
        committed.append(route.fetch())
        route.abort("connectionreset")

    page.route("**/v1/sync", lose_acceptance_reply, times=1)
    with page.expect_request("**/v1/sync", timeout=WAIT) as retry:
        started = time.monotonic()
        held.pop().fulfill(status=503, headers={"Retry-After": "3"}, json={"code": "unavailable"})
        page.evaluate('window.dispatchEvent(new Event("visibilitychange"))')
    assert time.monotonic() - started >= 2.98, "foreground skipped the server’s sync wait"
    assert retry.value.post_data_json == original
    assert retry.value.response() is None
    [reply] = committed
    [result] = reply.json()["results"]
    assert reply.ok and result["id"] == change["id"] and 200 <= result["status"] < 300

    def confirm_one_acceptance():
        _, saved = api("GET", f"/v1/sessions/{session_id}", token)
        assert [e["id"] for e in saved["events"] if e["kind"] == "conclusion_accepted"] == [event_id]
        # Older builds still ask for a draft. A model outage must not
        # affect this read, or fill any evidence of the actual repair.
        assert page.request.post(base + "/__e2e/assistant?down=1").ok
        try:
            _, legacy = api("GET", f"/v1/sessions/{session_id}/fix-draft", token)
            assert legacy["root_cause"].startswith("Failed fan run capacitor"), legacy
            assert not legacy["action"] and legacy["parts_used"] == [] and legacy["fault_codes"] == []
        finally:
            assert page.request.post(base + "/__e2e/assistant?down=0").ok

    expect(work).to_have_value("Inspected the terminals before replacing CAP-4505")
    assert not drafts, "requested a second draft while editing the report"
    page.remove_listener("request", watch_draft)

    step("recover a lost acceptance receipt and return to the same repair draft from Day")
    page.route("**/v1/sync", lambda route: held.append(route), times=1)
    with page.expect_request("**/v1/sync", timeout=WAIT) as replay:
        page.goto(base + "/")
    assert replay.value.post_data_json == original
    confirm_one_acceptance()
    expect(resume_report).to_contain_text("Resume repair draft", timeout=WAIT)
    expect(page.get_by_test_id("sync-banner")).to_contain_text("Sending 1 change", timeout=WAIT)
    shot(page, "14c-replaying-acceptance")
    assert len(held) == 1
    with page.expect_response(lambda r: r.url == base + "/v1/sync" and r.ok, timeout=WAIT):
        held.pop().continue_()
    # A response alone does not prove the local queue has reconciled.
    expect(page.get_by_text("Synced", exact=True)).to_be_visible(timeout=WAIT)
    confirm_one_acceptance()
    shot(page, "14c-guided-draft")
    context.set_offline(True)
    expect(page.get_by_text("Saved here", exact=True)).to_be_visible(timeout=WAIT)
    for destination in ("Profile", "Library"):
        page.get_by_role("tab", name=destination).click()
        shortcut = page.get_by_test_id("visit-shortcut").filter(visible=True)
        expect(shortcut).to_have_accessible_name("Resume repair draft for Harbor View Dental")
        shortcut.click()
        expect(page).to_have_url(f"{base}/session/{session_id}/close")
        expect(work).to_have_value("Inspected the terminals before replacing CAP-4505", timeout=WAIT)
        page.go_back()
        expect(shortcut).to_be_visible()
    page.get_by_role("tab", name="Day").click()
    page.get_by_role("button", name="View all jobs", exact=True).click()
    page.get_by_role("button", name="Resume repair draft", exact=True).filter(visible=True).click()
    expect(work).to_have_value("Inspected the terminals before replacing CAP-4505", timeout=WAIT)
    page.go_back()
    page.get_by_role("button", name=re.compile("^Open visit at Harbor View Dental")).click()
    context.set_offline(False)
    expect(resume_report).to_be_visible()
    resume_report.click()
    expect(page).to_have_url(f"{base}/session/{session_id}/close")

    step("choose the installed part and record the measured repair check")
    expect(cause).to_have_value(re.compile("capacitor"), timeout=WAIT)
    expect(work).to_have_value("Inspected the terminals before replacing CAP-4505")
    page.get_by_role("button", name="Parts", exact=True).click()
    expect(page.get_by_label("Part number", exact=True)).to_have_count(0)
    page.get_by_role("button", name="I used CAP-4505", exact=True).click()
    expect(page.get_by_label("Qty", exact=True)).to_have_value("")
    page.get_by_label("Qty", exact=True).fill("1")
    page.get_by_role("button", name="Parts", exact=True).click()
    shot(page, "15-fix-record")
    audit(page, "fix record")
    details = page.get_by_role("button", name="Codes & notes", exact=True)
    details.evaluate("el => el.scrollIntoView({block: 'end'})")
    details.click()
    expect(page.get_by_label("Service notes", exact=True)).to_be_in_viewport(ratio=0.98)
    expect(details).to_have_attribute("aria-expanded", "true")
    shot(page, "15a-codes-and-notes")
    details.click()
    expect(details).to_have_attribute("aria-expanded", "false")
    page.get_by_test_id("recheck").click()
    page.get_by_test_id("key-5").click()
    page.get_by_test_id("record-reading").click()
    expect(page.get_by_test_id("recheck")).to_contain_text("5 µF after repair")
    page.get_by_test_id("service-restored").click()
    page.get_by_test_id("fix-action").fill("Replaced CAP-4505 and tested the repair")
    expect(page.get_by_test_id("repair-draft-status")).to_contain_text("Draft saved")
    page.reload()
    expect(page.get_by_test_id("fix-action")).to_have_value("Replaced CAP-4505 and tested the repair", timeout=WAIT)
    expect(page.get_by_test_id("recheck")).to_contain_text("5 µF after repair")
    expect(page.get_by_test_id("service-restored")).to_be_checked()
    step("copy the complete handoff before reconnecting and compare it to the confirmed report")
    context.set_offline(True)
    expect(page.get_by_test_id("submit-fix")).to_contain_text("Save report offline", timeout=WAIT)
    expect(page.get_by_text("Save the report to send it when you reconnect.", exact=True)).to_be_visible()
    page.get_by_test_id("submit-fix").click()
    expect(page.get_by_test_id("fix-done")).to_contain_text("Saved on this phone", timeout=WAIT)
    expect(page.get_by_test_id("fix-done")).to_contain_text("S/N AC2291047")
    expect(page.get_by_test_id("repair-evidence")).to_contain_text("Within range")
    page.get_by_test_id("copy-fsm").click()
    expect(page.get_by_text("Office notes copied", exact=True)).to_be_visible(timeout=WAIT)
    offline_copy = page.evaluate("navigator.clipboard.readText()")
    assert "S/N AC2291047" in offline_copy and "Worse after lunch." in offline_copy, offline_copy
    shot(page, "16a-offline-handoff")
    page.get_by_role("button", name="View repair", exact=True).click()
    context.set_offline(False)
    expect(page.get_by_test_id("fix-done")).to_contain_text("Job closed", timeout=WAIT)
    shot(page, "16-job-closed")
    page.get_by_test_id("copy-fsm").click()
    expect(page.get_by_text("Office notes copied", exact=True)).to_be_visible(timeout=WAIT)
    shot(page, "16b-summary")
    audit(page, "service summary")
    summary = page.evaluate("navigator.clipboard.readText()")
    assert summary == offline_copy, (offline_copy, summary)
    assert "Parts used: CAP-4505" in summary, summary
    assert "step 1, ref 2" in summary and "3.1 µF before, 5 µF after" in summary, summary
    expect(page.get_by_test_id("copied-summary")).to_have_text(summary)
    page.get_by_test_id("summary-jobs").click()
    expect(page.get_by_test_id(f"job-{day['cancel_job']}")).to_be_visible(timeout=WAIT)

    review_report(page, context, day["diagnose_job"], token)

    step("keep a completed visit closed when opening an old close link")
    page.goto(f"{base}/session/{session_id}/close")
    expect(page.get_by_test_id("record-unavailable")).to_contain_text("already ended", timeout=WAIT)
    expect(page.get_by_test_id("submit-fix")).to_have_count(0)
    page.get_by_test_id("return-day").click()

    step("look up a fault code and zoom into its page")
    page.get_by_role("tab", name="Library").click()
    # The API can briefly throttle a read after a busy visit. Keep the search
    # in place and get the real results when the server's wait has elapsed.
    page.route("**/v1/library/search?*", lambda route: route.fulfill(
        status=429, headers={"Retry-After": "1"}, json={"code": "rate_limited"},
    ), times=1)
    page.get_by_test_id("library-search").fill("E7")
    expect(page.get_by_role("button", name="Clear search", exact=True).first).to_be_in_viewport(ratio=0.99)
    code = page.get_by_role("button", name=re.compile("^Fault code E7"))
    expect(code).to_be_visible(timeout=WAIT)
    expect(page.get_by_role("button", name="AR-48 Service Manual, page 3", exact=True)).to_be_visible()
    expect(page.get_by_text("Copied. Paste it into the job notes.")).to_have_count(0)
    shot(page, "17-library")
    audit(page, "library")
    code.click()
    expect(page.get_by_test_id("page-tab")).to_be_visible(timeout=WAIT)
    tabs = page.get_by_test_id("page-tab").get_by_role("tab")
    expect(tabs).to_have_count(2)
    assert tabs.evaluate_all("tabs => tabs.every(t => t.offsetHeight >= 48 && t.offsetWidth >= 48)")
    page.wait_for_timeout(800)
    shot(page, "18-manual-page")
    audit(page, "manual page")
    page.get_by_test_id("zoom-in").click()
    picture = page.get_by_role("img", name="AR-48 Service Manual, page 3")
    zoom = page.get_by_role("button", name="Zoom in", exact=True)
    fit = page.get_by_role("button", name="Fit page", exact=True)
    expect(fit).to_be_in_viewport(ratio=0.99)
    expect(picture).to_be_visible()
    page.wait_for_timeout(350)
    original = picture.bounding_box()
    zoom.click()
    page.wait_for_timeout(350)
    enlarged = picture.bounding_box()
    assert enlarged["width"] > original["width"] * 1.4
    assert abs(enlarged["x"] - original["x"]) < 2 and enlarged["y"] <= original["y"] + 1
    shot(page, "19-manual-page-zoomed")
    fit.click()
    page.wait_for_timeout(350)
    bounds = picture.bounding_box()
    assert bounds["y"] + bounds["height"] < fit.bounding_box()["y"], "the controls cover the page"
    # Keep the text under the finger when enlarging a section off-centre.
    x, y = bounds["x"] + 0.35 * bounds["width"], bounds["y"] + 0.26 * bounds["height"]
    page.mouse.dblclick(x, y, delay=40)
    page.wait_for_timeout(380)
    after = picture.bounding_box()
    assert after["width"] > bounds["width"] * 2
    assert abs((after["x"] + 0.35 * after["width"]) - x) < 3
    assert abs((after["y"] + 0.26 * after["height"]) - y) < 3
    page.go_back()

    step("search the same model on this phone without signal")
    page.get_by_role("button", name="Aurora Comfort AR-48", exact=True).click()
    expect(code).to_be_visible(timeout=WAIT)
    context.set_offline(True)
    expect(page.get_by_text("Saved pages", exact=True)).to_be_visible(timeout=WAIT)
    expect(page.get_by_text("Aurora Comfort AR-48", exact=True)).to_be_visible()
    expect(code).to_be_visible()
    shot(page, "19b-saved-library")
    code.click()
    expect(page.get_by_text("Showing page text offline.")).to_be_visible(timeout=5000)
    expect(page.get_by_text(re.compile("E4 Low pressure lockout: the low pressure switch"))).to_be_visible()
    shot(page, "19c-saved-page")
    context.set_offline(False)

    step("read the unit's service history")
    page.goto(f"{base}/asset/{day['asset']}")
    expect(page.get_by_text("Service history")).to_be_visible(timeout=WAIT)
    expect(page.get_by_role("button", name="Back to Day", exact=True)).to_be_visible()
    shot(page, "20-unit-history")
    audit(page, "unit history")
    page.get_by_role("button", name=re.compile("Failed fan run capacitor")).click()
    expect(page.get_by_test_id("copy-fsm")).to_be_visible(timeout=WAIT)
    expect(page.get_by_text("CAP-4505").first).to_be_visible()
    # The lead explicitly replaced the entire service note. The technician's
    # superseded follow-up must not be attributed to the saved report.
    expect(page.get_by_text("Checked again by the service lead", exact=True)).to_be_visible()
    evidence = page.get_by_test_id("repair-evidence")
    expect(evidence).to_contain_text("Before", timeout=WAIT)
    expect(evidence).to_contain_text("3.1")
    expect(evidence).not_to_contain_text("After")
    expect(evidence).not_to_contain_text("Within range")
    shot(page, "20b-fix-record")
    audit(page, "fix record view")
    step("read the earlier diagnosis from its completed report")
    earlier_report_log = page.get_by_role("button", name=re.compile("^Earlier visit log, Something else"))
    earlier_report_log.click(timeout=WAIT)
    expect(page.get_by_test_id("visit-issue")).to_contain_text("AC2291047", timeout=WAIT)
    expect(page.get_by_test_id("visit-notes").get_by_text("Something else", exact=True)).to_be_visible()
    expect(page.get_by_test_id("correct-last")).to_have_count(0)
    shot(page, "20bc-earlier-log")
    page.get_by_role("button", name="Close sheet", exact=True).click()
    expect(page.get_by_test_id("copy-fsm")).to_be_visible(timeout=WAIT)
    page.get_by_role("button", name="Back to unit", exact=True).click()
    expect(page.get_by_text("Previous repairs", exact=True)).to_be_visible(timeout=WAIT)

    step("open the same saved report from full service history without signal")
    context.set_offline(True)
    saved_detail = page.get_by_text(re.compile("^Showing the copy saved")).filter(visible=True)
    expect(saved_detail).to_be_visible(timeout=WAIT)
    page.get_by_role("button", name="Service history", exact=True).last.click()
    repair = page.get_by_role("button", name=re.compile("fan does not spin"))
    repair.click(timeout=WAIT)
    expect(page.get_by_test_id("copy-fsm")).to_be_visible(timeout=WAIT)
    expect(saved_detail).to_be_visible(timeout=WAIT)
    expect(page.get_by_text("Checked again by the service lead", exact=True)).to_be_visible()
    page.get_by_role("button", name="Back to history", exact=True).click()
    expect(repair).to_be_visible(timeout=WAIT)
    expect(page.get_by_role("button", name="Back to unit", exact=True)).to_be_visible()
    shot(page, "20ba-saved-history")
    audit(page, "saved equipment history")
    unit_path = f"{base}/v1/assets/{day['asset']}"
    held_unit = []
    page.route(unit_path, lambda route: held_unit.append(route), times=1)
    with page.expect_request(unit_path, timeout=WAIT):
        context.set_offline(False)
    expect(saved_detail).to_be_visible()
    held_unit[0].continue_()
    expect(saved_detail).to_have_count(0, timeout=WAIT)

    step("withhold refused equipment after restarting with no connection to the API")
    page.route(unit_path, lambda route: route.fulfill(status=403, json={"code": "forbidden"}))
    with page.expect_response(unit_path) as refusal:
        page.reload()
    assert refusal.value.status == 403
    missing = page.get_by_test_id("record-unavailable")
    expect(missing).to_contain_text("Unit not available", timeout=WAIT)
    page.unroute(unit_path)
    page.route(unit_path, lambda route: route.abort("internetdisconnected"))
    page.reload()
    expect(missing).to_contain_text("Unit not available", timeout=WAIT)
    expect(repair).to_have_count(0)
    expect(page.get_by_text("AC2291047", exact=True)).to_have_count(0)
    shot(page, "20bb-refused-history")
    page.unroute(unit_path)
    page.get_by_test_id("retry-record").click()
    expect(repair).to_be_visible(timeout=WAIT)

    step("keep a readable report useful when its transcript is unavailable")
    _, completed = api("GET", f"/v1/jobs/{day['diagnose_job']}", token)
    session_path = f"{base}/v1/sessions/{session_id}"
    page.route(session_path, lambda route: route.fulfill(status=403, json={"code": "forbidden"}))
    with page.expect_response(session_path) as refused:
        page.goto(f"{base}/fix/{completed['fix_record_id']}")
    assert refused.value.status == 403
    expect(page.get_by_test_id("copy-fsm")).to_be_visible(timeout=WAIT)
    transcript = page.get_by_role("button", name=re.compile("Session transcript"))
    expect(transcript).to_have_count(0)
    expect(page.get_by_test_id("repair-evidence")).to_have_count(0)
    audit(page, "report without access to transcript")
    page.unroute(session_path)
    page.route(session_path, lambda route: route.abort("internetdisconnected"))
    page.reload()
    expect(page.get_by_text("Reconnect to load the transcript.", exact=True)).to_be_visible(timeout=WAIT)
    expect(transcript).to_have_count(0)
    page.unroute(session_path)
    page.get_by_role("button", name="Retry transcript", exact=True).click()
    expect(transcript).to_be_visible(timeout=WAIT)
    expect(page.get_by_test_id("repair-evidence")).to_contain_text("3.1")

    replacement = manual_visit(page, context)
    review_refused_report(page, context, replacement)
    review_reopened_report(page, context, dispatcher)
    review_duplicate_unit(page, context)

    step("create a job with no signal")
    page.goto(base + "/")
    expect(page.get_by_test_id("new-job")).to_be_visible(timeout=WAIT)
    context.set_offline(True)
    page.get_by_test_id("new-job").click()
    customer = ("Walk-in cooler alarm at the bakery.\n"
                "The manager only hears it after opening the loading doors. "
                "The alarm stops by the time the morning delivery leaves.\n"
                "Use the service entrance and check in with reception.")
    field = page.get_by_test_id("reported-fault")
    expect(field).to_have_value("")
    field.fill(customer)
    page.get_by_test_id("choose-site").click()
    page.get_by_test_id("new-site").click()
    page.get_by_test_id("site-name").fill("Wrong location")
    page.get_by_test_id("add-site").click()
    page.get_by_test_id("site-chosen").click()
    page.get_by_role("button", name="Leave site blank", exact=True).click()
    expect(page.get_by_test_id("choose-site")).to_be_visible()
    air = page.get_by_role("checkbox", name="Poor airflow")
    noise = page.get_by_role("checkbox", name="Unusual noise")
    air.click()
    noise.click()
    air.click()
    expect(air).not_to_be_checked()
    expect(noise).to_be_checked()
    expect(field).to_have_value(customer + "\nUnusual noise")
    shot(page, "21-new-job-offline")
    page.get_by_test_id("create-job").click()
    expect(page.get_by_test_id("job-primary")).to_be_visible(timeout=WAIT)
    bakery_id = page.url.rsplit("/", 1)[-1]
    shot(page, "22-offline-job")
    page.get_by_role("button", name="Show full issue", exact=True).click()
    full_issue = page.get_by_text(customer + "\nUnusual noise", exact=True).filter(visible=True)
    expect(full_issue).to_be_visible()
    assert full_issue.evaluate("el => el.scrollHeight <= el.clientHeight + 1")
    page.get_by_role("button", name="Show less", exact=True).click()
    page.go_back()
    expect(page.get_by_test_id("resume-new-job")).to_have_count(0)
    visit = page.get_by_test_id(f"job-{bakery_id}")
    expect(visit).to_be_visible(timeout=WAIT)
    assert visit.bounding_box()["height"] < page.viewport_size["height"] * 0.6

    step("cancel an accidental booking before it has been sent")
    page.get_by_test_id("new-job").click()
    page.get_by_test_id("reported-fault").fill("Duplicate booking at the bakery")
    page.get_by_test_id("create-job").click()
    expect(page.get_by_test_id("job-primary")).to_be_visible(timeout=WAIT)
    duplicate = page.url.rsplit("/", 1)[-1]
    page.get_by_role("button", name="Manage job", exact=True).click()
    cancel = page.get_by_role("button", name="Cancel job", exact=True)
    expect(cancel).to_be_in_viewport(ratio=1)
    cancel.click()
    panel = page.get_by_label("Cancel this job?", exact=True)
    expect(panel.get_by_text("Duplicate booking at the bakery")).to_be_in_viewport(ratio=1)
    expect(page.get_by_test_id("confirm-cancel")).to_be_in_viewport(ratio=1)
    shot(page, "22b-cancel")
    page.get_by_test_id("confirm-cancel").click()
    expect(page.get_by_test_id(f"job-{duplicate}")).to_contain_text("Cancelling", timeout=WAIT)

    step("cancel a job offline after dispatch changed it")
    page.get_by_test_id(f"job-{day['cancel_job']}").click()
    page.get_by_role("button", name="Manage job").click()
    page.get_by_text("Cancel job", exact=True).click()
    page.get_by_test_id("confirm-cancel").click()
    cancelled = page.get_by_test_id(f"job-{day['cancel_job']}")
    expect(cancelled).to_contain_text("Cancelling", timeout=WAIT)
    expect(cancelled).to_contain_text("Waiting to send")
    shot(page, "23-jobs-offline")
    audit(page, "jobs offline")
    token = page.evaluate("localStorage.getItem('dd.token')")
    _, job = api("GET", f"/v1/jobs/{day['cancel_job']}", token)
    api("PATCH", f"/v1/jobs/{day['cancel_job']}", token, {"reported_fault": "Front desk thermostat: customer called back"}, {"If-Match": f'"{job["version"]}"'})
    context.set_offline(False)
    attention = page.get_by_role("button", name=re.compile("need.*attention", re.I))
    expect(attention.first).to_be_visible(timeout=WAIT)
    _, created = api("GET", f"/v1/jobs/{bakery_id}", token)
    assert created["reported_fault"] == customer + "\nUnusual noise"
    _, cancelled_copy = api("GET", f"/v1/jobs/{duplicate}", token)
    assert cancelled_copy["status"] == "cancelled"
    expect(page.get_by_test_id(f"job-{duplicate}")).to_have_count(0, timeout=WAIT)
    shot(page, "24-needs-attention-banner")
    attention.first.click()
    expect(page.get_by_test_id("attention-discard")).to_be_visible(timeout=WAIT)
    expect(page.get_by_test_id("attention-retry")).to_have_count(0)  # a conflict would come back again
    details = page.get_by_test_id("attention-details")
    details.scroll_into_view_if_needed()
    before = details.bounding_box()
    details.click()
    card = page.get_by_test_id(re.compile(r"^attention-[0-9a-f]{8}-"))
    fault = card.get_by_text("Front desk thermostat: customer called back", exact=True)
    expect(fault).to_be_visible()
    expect(details).to_have_attribute("aria-expanded", "true")
    assert abs(details.bounding_box()["y"] - before["y"]) <= 2, "details button jumped"
    assert fault.bounding_box()["width"] >= page.viewport_size["width"] * 0.6
    fault.scroll_into_view_if_needed()
    shot(page, "25-needs-attention")
    audit(page, "needs attention")
    page.get_by_test_id("attention-discard").click()
    page.get_by_test_id("confirm-discard").click()
    expect(page.get_by_text("Nothing to review")).to_be_visible(timeout=WAIT)
    expect(page.get_by_text("Nothing is waiting to send.", exact=True).filter(visible=True)).to_be_visible()
    discarded = page.get_by_role("alert").filter(has_text="Change discarded")
    expect(discarded).to_be_in_viewport(ratio=1)
    page.go_back()

    step("check sync state and devices, then sign out")
    page.get_by_role("tab", name="Profile").click()
    expect(page.get_by_text("Everything synced")).to_be_visible(timeout=WAIT)
    assert discarded.count() == 0, "A discarded change still covers the Profile header"
    check_status_bar(page, page.get_by_test_id("sign-out"))
    shot(page, "26-me")
    audit(page, "me")
    review_devices(page, context)
    step("recover an unsent job after a revoked session and a different technician signing in")
    page.goto(base + "/")
    expect(page.get_by_test_id("new-job")).to_be_visible(timeout=WAIT)
    context.set_offline(True)
    page.get_by_test_id("new-job").click()
    pending_fault = "Roof fan intermittent after rain"
    page.get_by_test_id("reported-fault").fill(pending_fault)
    page.get_by_test_id("create-job").click()
    expect(page.get_by_test_id("job-primary")).to_be_visible(timeout=WAIT)
    pending_id = page.url.split("/job/")[-1].split("?")[0]
    step("leave sign-out safely when reviewing an unsent job")
    page.go_back()
    page.get_by_role("tab", name="Profile").click()
    page.get_by_test_id("sign-out").click()
    expect(page.get_by_role("heading", name="Delete 1 unsent change?", exact=True)).to_be_visible()
    page.get_by_role("button", name=re.compile("^Review unsent work")).click()
    queue = page.get_by_role("heading", name="On this phone", exact=True)
    expect(queue).to_be_visible()
    expect(page.get_by_text(pending_fault, exact=True).filter(visible=True)).to_be_visible()
    shot(page, "26a-queue")
    page.get_by_role("button", name="Done", exact=True).click()
    expect(page.get_by_test_id("sign-out")).to_be_visible()
    expect(page.get_by_test_id("confirm-sign-out")).to_have_count(0)
    expect(page.get_by_role("button", name=re.compile("^Sync status: Offline.*Waiting, 1"))).to_be_visible()
    shot(page, "26a-kept")
    retire_with_unsent_work(page, context)
    api("POST", "/v1/auth/sign-out", token)
    with page.expect_response(lambda res: res.url == base + "/v1/me" and res.status == 401, timeout=WAIT):
        context.set_offline(False)
    expect(page.get_by_role("heading", name="Sign in again")).to_be_visible(timeout=WAIT)
    shot(page, "26c-expired")
    replayed = []
    page.on("request", lambda req: replayed.append(req.post_data) if req.url.endswith("/v1/sync") else None)

    def sign_in_again(email):
        page.get_by_test_id("email").fill(email)
        page.get_by_test_id("send-code").click()
        expect(page.get_by_test_id("code")).to_be_editable(timeout=WAIT)
        page.get_by_test_id("code").fill(sign_in_code(email))
        expect(page.get_by_role("tab", name="Profile")).to_be_visible(timeout=WAIT)

    sign_in_again("dispatch@example.test")
    expect(page.get_by_test_id("profile-initials").first).to_have_text("SD")
    check_empty_day(page)
    expect(page.get_by_text(pending_fault, exact=True)).to_have_count(0)
    page.get_by_role("tab", name="Profile").click()
    expect(page.get_by_text("Everything synced")).to_be_visible(timeout=WAIT)
    page.get_by_test_id("sign-out").click()
    page.get_by_test_id("confirm-sign-out").click()
    expect(page.get_by_test_id("email")).to_be_visible(timeout=WAIT)
    assert not replayed, "dispatched another person's pending change"

    step("lose the connection for job reads immediately after the server accepts the change")
    jobs_url = re.compile(r"/v1/jobs(?:/|\?|$)")
    page.route(jobs_url, lambda route: route.abort("internetdisconnected") if route.request.method == "GET" else route.continue_())
    sign_in_again(day["tech_email"])
    expect(page.get_by_test_id(f"job-{pending_id}")).to_contain_text(pending_fault, timeout=WAIT)
    page.get_by_role("tab", name="Profile").click()
    expect(page.get_by_text("Everything synced")).to_be_visible(timeout=WAIT)
    assert len(replayed) == 1 and pending_id in replayed[0], "unsent job did not resume exactly once"
    token = page.evaluate("localStorage.getItem('dd.token')")
    _, saved = api("GET", f"/v1/jobs/{pending_id}", token)
    assert saved["reported_fault"] == pending_fault
    page.goto(base + "/")
    recovered = page.get_by_test_id(f"job-{pending_id}")
    expect(recovered).to_contain_text(pending_fault, timeout=WAIT)
    recovered.click()
    expect(page.get_by_test_id("job-primary")).to_be_visible(timeout=WAIT)
    expect(page.get_by_role("heading", name=pending_fault, exact=True)).to_be_visible(timeout=WAIT)
    shot(page, "26d-last-response")
    page.unroute(jobs_url)

    review_existing_diagnosis(page, context, token)

    step("check the last confirmed sync after restarting the app")
    page.goto(base + "/me")
    status = page.get_by_role("button", name="Sync status: Everything synced")
    expect(status).to_have_accessible_name(
        re.compile(r"Last sync, .*\d\d:\d\d UTC.*Available offline, \d+ pages?"), timeout=WAIT)
    expect(status).to_contain_text(re.compile(r"\d\d:\d\d UTC"), timeout=WAIT)
    status.click()
    expect(page.get_by_text("All caught up", exact=True)).to_be_visible(timeout=WAIT)
    expect(page.get_by_test_id("sync-now")).to_have_count(0)
    shot(page, "26e-confirmed")
    audit(page, "confirmed sync")
    page.get_by_role("button", name="Done", exact=True).click()
    page.get_by_test_id("sign-out").click()
    expect(page.get_by_test_id("confirm-sign-out")).to_be_visible(timeout=WAIT)
    shot(page, "27-sign-out")
    audit(page, "sign-out sheet")
    step("revoke the original session after a short rate limit while locking the phone")
    leaving = page.evaluate("localStorage.getItem('dd.token')")
    page.route(base + "/v1/auth/sign-out", lambda route: route.fulfill(
        status=429, headers={"Retry-After": "1"}, json={"code": "rate_limited"},
    ), times=1)
    page.get_by_test_id("confirm-sign-out").click()
    expect(page.get_by_test_id("email")).to_be_visible(timeout=WAIT)
    assert page.evaluate("localStorage.getItem('dd.token')") is None
    try:
        api("GET", "/v1/me", leaving)
    except urllib.error.HTTPError as error:
        assert error.code == 401
    else:
        raise AssertionError("the phone cleared its token but the server still accepted that session")


with sync_playwright() as driver:
    browser = driver.chromium.launch(
        executable_path=os.environ.get("CHROME_BIN") or shutil.which("google-chrome"),
        args=["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", f"--use-file-for-fake-video-capture={video}"],
    )
    context = browser.new_context(
        viewport={"width": int(os.environ.get("MOBILE_E2E_WIDTH", 390)), "height": int(os.environ.get("MOBILE_E2E_HEIGHT", 844))}, device_scale_factor=2, is_mobile=True, has_touch=True,
        # Put the phone on a different calendar day from the UTC company.
        timezone_id="Pacific/Pago_Pago" if time.gmtime().tm_hour < 10 else "Pacific/Kiritimati",
        locale="en-US", permissions=["camera", "clipboard-read", "clipboard-write"],
    )
    page = context.new_page()
    page.on("pageerror", lambda error: errors.append(f"page error: {error}"))
    page.on("console", lambda message: errors.append(f"console: {message.text}") if message.type == "error" else None)
    try:
        field_day(page, context)
    except Exception:
        for message in errors:
            if not message.startswith("console: Failed to load resource:"):
                print(message, flush=True)
        print(page.locator("body").inner_text()[:1400], flush=True)
        shot(page, "failure")
        raise
    finally:
        browser.close()

for name, found in issues:
    print(f"axe {name}: {found}")
# Chromium reports the deliberately interrupted requests and refused operations
# as resource failures. Never filter a JS exception, even with the same text.
failures = [e for e in errors if not e.startswith("console: Failed to load resource:")]
for error in failures:
    print(error)
if issues or failures:
    sys.exit(1)
print("mobile field flow passed")
