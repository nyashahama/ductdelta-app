"""Two isolated companies go from dispatch through offline work and back to the office."""

import base64
import csv
import hashlib
import io
import json
import os
import re
import shutil
import sys
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

base = sys.argv[1]
day = json.load(sys.stdin)
shots = os.getenv("MOBILE_E2E_SHOTS")
width = int(os.getenv("MOBILE_E2E_WIDTH", "390"))
height = int(os.getenv("MOBILE_E2E_HEIGHT", "844"))
expect.set_options(timeout=15000)


def capture(page, name):
    if shots:
        path = Path(shots) / ("office-" + name + ".png")
        path.parent.mkdir(parents=True, exist_ok=True)
        page.screenshot(path=path, full_page=True)


def code(context, email):
    response = context.request.get(base + "/__e2e/code", params={"email": email})
    assert response.ok
    return response.text()


def office(browser, email, *, compact=False):
    # The company works in UTC. An office user can be travelling elsewhere.
    viewport = {"width": 320, "height": 568} if compact else {"width": 1320, "height": 820}
    context = browser.new_context(viewport=viewport, timezone_id="America/Los_Angeles")
    auth = base + "/v1/auth/email/"
    assert context.request.post(auth + "start", data={"email": email}).ok
    assert context.request.post(auth + "verify", data={
        "email": email, "code": code(context, email), "client": "web",
    }).ok
    # The scripted office can fill four CSV files in seconds. Stay inside the
    # per-user allowance (2 requests/s, burst of 30), leaving room for redirects
    # and direct API assertions. Never replay a refused request.
    next_slot = 0.0

    def pace(route):
        nonlocal next_slot
        now = time.monotonic()
        next_slot = max(next_slot + 0.5, now - 8)
        if next_slot > now:
            time.sleep(next_slot - now)
        route.continue_()

    context.route(re.compile(re.escape(base) + r"/(?:admin|app|v1)(?:/|$)"), pace)
    return context.new_page()


def protected_links(browser):
    page = browser.new_page(viewport={"width": width, "height": height})
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    try:
        job = day["diagnose_job"]
        for path in ["/", f"/job/{job}/follow-up", f"/session/{job}/help", "/help", f"/help/{job}"]:
            page.goto(base + path)
            expect(page.get_by_test_id("email")).to_be_visible(timeout=6500)
            expect(page.get_by_test_id("send-message")).to_have_count(0)
    finally:
        if errors:
            print("Direct link", path, "page errors", errors, flush=True)
        capture(page, "signed-out")
        page.context.close()
    assert not errors, errors


def export_jobs(page):
    page.goto(base + "/admin/exports")
    with page.expect_download() as file:
        page.get_by_role("button", name="Download work orders CSV").click()
    with file.value.path().open(encoding="utf-8-sig", newline="") as stream:
        return list(csv.DictReader(stream))


def upload(page, data, kind="jobs"):
    page.locator("#import-kind").select_option(kind)
    page.locator("#import-file").set_input_files({
        "name": kind + ".csv", "mimeType": "text/csv", "buffer": data,
    })
    page.get_by_role("button", name="Run dry run").click()
    expect(page).to_have_url(re.compile(r"/admin/imports/[0-9a-f-]+$"))
    try:
        expect(page.locator("main [role=status]")).to_have_text("Completed")
    except AssertionError:
        result = page.request.get(base + "/v1/imports/" + page.url.split("/")[-1])
        print("Import status", result.status, result.json().get("status"), flush=True)
        raise


def count(page, label, expected):
    # The number immediately after its own field, even when several are zero.
    value = page.locator("dt").filter(has_text=re.compile("^" + label + "$"))
    expect(value.locator("xpath=following-sibling::dd[1]")).to_have_text(str(expected))


def import_jobs(page):
    loader = "**/assets/tenant-data.js"
    page.route(loader, lambda route: route.abort())
    page.goto(base + "/admin/imports")
    expect(page.get_by_role("button", name="Run dry run")).to_be_disabled()
    expect(page.locator("#import-upload-status")).to_contain_text("Reload")
    page.unroute(loader)
    data = template_rows(page, "Work orders", [
        ["OPS-42", "AR-48-FIELD", "2025-12-16", "", "Fan stopped, verify display", "", day["tech_email"]],
        ["OPS-43", "missing", "2025-12-16", "", "Unknown unit", "", day["tech_email"]],
    ])
    upload(page, data)
    preview = page.url
    count(page, "Would create", 1)
    count(page, "Rejected", 1)
    report = page.get_by_role("link", name="Download rejected rows").get_attribute("href")
    errors = page.request.get(report)
    assert errors.ok and "asset" in errors.text().lower()
    capture(page, "import-preview")
    page.get_by_role("link", name="run a new dry run").click()
    expect(page.locator("#import-kind")).to_have_value("jobs", timeout=2000)
    assert not any(job["external_ref"] == "OPS-42" for job in export_jobs(page))
    page.goto(preview)
    page.get_by_role("button", name="Apply valid rows").click()
    expect(page.get_by_role("link", name="Check team assignments")).to_be_visible()
    count(page, "Created", 1)
    count(page, "Rejected", 1)
    page.goto(base + "/admin/imports")
    upload(page, data)
    count(page, "Would create", 0)
    expect(page.get_by_role("button", name="Apply valid rows")).to_have_count(0)
    jobs = [job for job in export_jobs(page) if job["external_ref"] in ("OPS-42", "OPS-43")]
    assert len(jobs) == 1 and jobs[0]["external_ref"] == "OPS-42", jobs
    assert jobs[0]["assigned_email"] == day["tech_email"] and jobs[0]["status"] == "open"
    print("Preview, rejection report, apply, repeat and export passed", flush=True)
    return jobs[0]["job_id"]


def phone(browser, email, errors):
    context = browser.new_context(viewport={"width": width, "height": height},
                                  is_mobile=True, has_touch=True)
    context.grant_permissions(["clipboard-read", "clipboard-write"], origin=base)
    page = context.new_page()
    page.set_default_timeout(14000)
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.goto(base + "/")
    page.get_by_test_id("email").fill(email)
    page.get_by_test_id("send-code").click()
    page.get_by_test_id("code").wait_for(state="attached")
    page.get_by_test_id("code").fill(code(context, email))
    expect(page.get_by_role("tab").first).to_be_visible()
    return page


def begin_visit(tech, job):
    row = tech.get_by_test_id("job-" + job)
    expect(row).to_contain_text("OPS-42")
    expect(row).to_contain_text("AC2291047")
    capture(tech, "imported-day")
    row.click()
    expect(tech.get_by_test_id("job-primary")).to_be_visible()
    capture(tech, "assigned-unit")
    tech.get_by_test_id("job-primary").click()
    tech.get_by_test_id("start-session").click()
    expect(tech.get_by_test_id("step-title")).to_have_text("More evidence needed")
    expect(tech.get_by_text("WRONG-884", exact=False)).to_have_count(0)
    expect(tech.get_by_test_id("accept-conclusion")).to_have_count(0)
    expect(tech.get_by_test_id("ask-lead")).to_be_visible()
    capture(tech, "unsupported")
    tech.goto(base + "/")
    preview = tech.get_by_test_id("visit-preview")
    expect(preview).to_contain_text("More evidence needed")
    expect(preview).to_contain_text(re.compile("paused", re.I), timeout=3500)
    expect(preview).not_to_contain_text("Open the step for instructions")
    expect(preview).not_to_contain_text("In progress")
    expect(tech.get_by_test_id("resume-" + job)).to_have_accessible_name("View visit")
    preview.scroll_into_view_if_needed()
    capture(tech, "paused-day")
    tech.get_by_test_id("resume-" + job).click()
    expect(tech.get_by_test_id("ask-lead")).to_be_visible()


def ask(tech):
    submitted = []
    text = "The display does not match the manual. Can you review the model?"
    tech.on("request", lambda r: submitted.append(r.post_data_json)
            if r.method == "POST" and r.url.endswith("/help") else None)
    tech.context.set_offline(True)
    tech.get_by_test_id("ask-lead").click()
    field = tech.get_by_label("Your question", exact=True)
    field.fill(text)
    expect(tech.get_by_text("OPS-42", exact=False).filter(visible=True)).to_be_visible()
    expect(tech.get_by_text("Draft saved on this phone")).to_be_visible()
    expect(tech.get_by_test_id("send-message")).to_have_count(0)
    capture(tech, "unsent")
    tech.go_back()
    tech.get_by_test_id("ask-lead").click()
    expect(field).to_have_value(text)
    tech.context.set_offline(False)
    tech.get_by_role("button", name="Morgan Jacobs · Lead", exact=True).click()
    send = tech.get_by_test_id("send-message")
    expect(send).to_have_accessible_name("Send to Morgan Jacobs")
    expect(send).to_be_enabled()
    capture(tech, "recipient")
    assert not submitted

    def lose_receipt(route):
        if route.request.method != "POST":
            route.continue_()
            return
        assert route.fetch().status == 201
        route.abort("connectionreset")

    tech.route("**/v1/sessions/*/help", lose_receipt)
    send.click()
    expect(tech.get_by_test_id("lead-receipt")).to_contain_text("Sent to Morgan Jacobs")
    expect(tech.get_by_test_id("lead-receipt")).to_contain_text("UTC")
    tech.unroute("**/v1/sessions/*/help", lose_receipt)
    expect(send).to_have_count(0)
    assert len(submitted) == 1 and submitted[0]["question"] == text, submitted
    capture(tech, "receipt")
    return submitted[0]["id"]


def answer(tech, lead, request):
    lead.get_by_test_id("lead-inbox").click()
    item = lead.get_by_test_id("request-" + request)
    expect(item).to_contain_text("OPS-42")
    capture(lead, "inbox")
    item.click()
    expect(lead.get_by_text("Synced visit", exact=True)).to_be_visible()
    expect(lead.get_by_text("AC2291047", exact=False).filter(visible=True)).to_be_visible()
    expect(lead.get_by_text("More evidence needed")).to_be_visible()
    expect(lead.get_by_text("WRONG-884", exact=False)).to_have_count(0)
    capture(lead, "question")
    lead.get_by_role("button", name="Acknowledge", exact=True).click()
    expect(lead.get_by_text("Acknowledged", exact=True)).to_be_visible()
    refresh = tech.get_by_role("button", name="Check for updates", exact=True)
    refresh.click()
    expect(tech.get_by_test_id("lead-receipt")).to_contain_text("Seen by Morgan Jacobs")
    reply = "Please confirm the serial on the original work order. Keep the visit open for a return."
    lead.get_by_label("Your reply", exact=True).fill(reply)
    lead.get_by_test_id("send-message").click()
    expect(lead.get_by_text("Reply sent", exact=True)).to_be_visible()
    refresh.click()
    expect(tech.get_by_test_id("lead-receipt")).to_contain_text(reply)
    capture(tech, "replied")
    tech.go_back()
    expect(tech.get_by_test_id("ask-lead")).to_contain_text("Reply from Morgan Jacobs")
    tech.context.set_offline(True)
    tech.get_by_test_id("ask-lead").click()
    expect(tech.get_by_text(re.compile("^Saved replies · "))).to_be_visible(timeout=3000)
    expect(tech.get_by_test_id("saved-reply")).to_contain_text(reply)
    expect(tech.get_by_test_id("send-message")).to_have_count(0)
    capture(tech, "offline-reply")
    tech.context.set_offline(False)
    expect(tech.get_by_test_id("lead-receipt")).to_contain_text(reply)
    tech.go_back()
    expect(tech.get_by_test_id("ask-lead")).to_contain_text("Reply from Morgan Jacobs")
    print("Offline draft, one explicit send, lost receipt, acknowledgement and reply passed", flush=True)


def exported(page, job):
    matches = [row for row in export_jobs(page) if row["external_ref"] == "OPS-42"]
    assert len(matches) == 1 and matches[0]["job_id"] == job, matches
    return matches[0]


def copy_after_refusal(tech, path):
    # Copy checks the latest office record. Even a short 429 must not
    # authorize the saved text, or require a second tap when the check passes.
    button = tech.get_by_role("button", name="Copy customer update", exact=True)
    expect(button).to_be_visible()
    tech.evaluate("navigator.clipboard.writeText('unchanged')")

    def refuse(route):
        assert route.request.method == "GET"
        route.fulfill(status=429, headers={"Retry-After": "1"}, json={"code": "rate_limited"})

    tech.route("**" + path + ("*" if path.endswith("/") else ""), refuse, times=1)
    with tech.expect_response(lambda r: r.status == 429 and path in r.url):
        button.click()
    assert tech.evaluate("navigator.clipboard.readText()") == "unchanged"
    expect(tech.get_by_text("Customer update copied", exact=True)).to_be_visible()
    return tech.evaluate("navigator.clipboard.readText()")


def follow_up(tech, dispatcher, job):
    summary = "The fan is still off. The display needs a return visit."
    action = "Check the model number and bring a replacement display."
    due = (datetime.now(timezone.utc) + timedelta(days=2)).date().isoformat()
    tech.get_by_test_id("session-menu").click()
    tech.get_by_test_id("menu-follow-up").click()
    tech.get_by_role("button", name="Waiting for a part", exact=True).click()
    tech.get_by_label("Work done and current service", exact=True).fill(summary)
    tech.get_by_label("Next action", exact=True).fill(action)
    tech.get_by_role("button", name="Morgan Jacobs", exact=True).click()
    tech.get_by_label("Next customer update by", exact=True).fill(due)
    tech.get_by_role("button", name="Save follow-up", exact=True).click()
    copied = copy_after_refusal(tech, "/v1/jobs/" + job + "/follow-up")
    assert all(item in copied for item in (summary, action, due)), copied
    assert not any(item in copied for item in ("Morgan", "WRONG-884", "Alex")), copied
    capture(tech, "update")
    dispatcher.goto(base + "/admin")
    updates = dispatcher.locator('main a[href="/admin/follow-ups"]')
    expect(updates).to_have_text("Follow-ups 1")
    capture(dispatcher, "support")
    updates.click()
    dispatcher.locator('a[href="/admin/follow-ups/' + job + '"]').click()
    expect(dispatcher.locator("#customer-summary")).to_have_text(copied)
    capture(dispatcher, "return")
    pending = exported(dispatcher, job)
    assert pending["status"] == "in_progress" and not pending["fix_id"], pending
    assert pending["visit_result"] == "awaiting_part" and pending["follow_up_owner"] == "Morgan Jacobs", pending
    assert pending["customer_update_by"] == due and pending["next_action"] == action, pending
    tech.go_back()
    # The job may already include the office's revision when a new draft
    # starts offline. A matching version alone cannot show the owner was seen.
    tech.context.set_offline(True)
    tech.get_by_test_id("session-menu").click()
    tech.get_by_test_id("menu-follow-up").click()
    tech.get_by_role("button", name="Unable to verify", exact=True).click()
    tech.get_by_label("Next action", exact=True).fill("Unsent alternative")
    expect(tech.get_by_text("Draft saved on this phone")).to_be_visible()
    tech.context.set_offline(False)
    expect(tech.get_by_text("Waiting for a part · Morgan Jacobs", exact=True)).to_be_in_viewport(ratio=0.95, timeout=4500)
    expect(tech.get_by_text("Continue editing draft", exact=True)).to_be_visible()
    expect(tech.get_by_role("button", name="Save follow-up", exact=True)).to_have_count(0)
    summary_card = tech.get_by_test_id("plan-draft-summary")
    expect(summary_card).to_contain_text("Unsent alternative")
    expect(summary_card).to_contain_text("Unable to verify")
    expect(summary_card).to_contain_text("No owner chosen")
    capture(tech, "draft-and-office")
    summary_card.scroll_into_view_if_needed()
    capture(tech, "draft-only")
    tech.get_by_role("button", name="Discard draft", exact=True).click()
    tech.get_by_role("button", name="Confirm discard", exact=True).click()
    expect(tech.get_by_role("button", name="Edit follow-up", exact=True)).to_be_visible()
    assert exported(dispatcher, job)["next_action"] == action
    changed_commitment(tech, dispatcher, job, action)
    tech.go_back()
    print("Open visit, named follow-up, customer copy and office export agree", flush=True)


def changed_commitment(tech, dispatcher, job, action):
    path = base + "/v1/jobs/" + job + "/follow-up"
    dispatcher.goto(base + "/admin/follow-ups/" + job)
    expect(dispatcher.locator("#next-action")).to_have_value(action)
    held = []
    tech.route(path, lambda route: held.append(route), times=1)
    with tech.expect_request(path, timeout=7000):
        tech.evaluate("window.dispatchEvent(new Event('visibilitychange'))")
    copy = tech.get_by_role("button", name="Copy customer update", exact=True)
    expect(copy).to_have_count(0, timeout=2300)
    expect(tech.get_by_text(action, exact=False)).to_have_count(0, timeout=2300)
    previous = held[0].fetch().json()
    assert previous["pending"]["next_action"] == action
    updated = "Call to confirm delivery before coming back."
    dispatcher.locator("#next-action").fill(updated)
    dispatcher.get_by_role("button", name="Save follow-up", exact=True).click()
    expect(dispatcher.locator("#customer-summary")).to_contain_text(updated)
    with tech.expect_response(path, timeout=9000):
        tech.evaluate("window.dispatchEvent(new Event('visibilitychange'))")
    held[0].fulfill(json=previous)
    copy.click()
    expect(tech.get_by_text("Customer update copied", exact=True)).to_be_visible()
    message = tech.evaluate("navigator.clipboard.readText()")
    assert updated in message and action not in message, message
    expect(dispatcher.locator("#customer-summary")).to_have_text(message)
    capture(tech, "updated-promise")

    # Neither reader changes screens. Dispatch revises the same open plan.
    second = dispatcher.context.new_page()
    second.goto(dispatcher.url)
    second.locator("#summary").fill("Unsent office correction")
    second.route(path, lambda route: route.fulfill(status=503, body="Temporarily unavailable"), times=1)
    second.get_by_role("button", name="Copy customer update", exact=True).click()
    expect(second.locator("[data-copy-status]")).to_contain_text("Nothing copied")
    expect(second.locator("#customer-summary")).to_be_hidden()
    expect(second.get_by_role("heading", name="Current plan")).to_have_count(0)
    second.get_by_role("button", name="Check saved plan", exact=True).click()
    expect(second.locator("#customer-summary")).to_have_text(message)
    expect(second.locator("[data-copy-status]")).to_contain_text("Review")
    revised = "Bring the display on Friday."
    dispatcher.locator("#next-action").fill(revised)
    dispatcher.get_by_role("button", name="Save follow-up", exact=True).click()
    expect(dispatcher.locator("#customer-summary")).to_contain_text(revised)
    second.get_by_role("button", name="Copy customer update", exact=True).click()
    expect(second.locator("[data-copy-status]")).to_contain_text("Nothing copied")
    expect(second.locator("#customer-summary")).to_be_hidden()
    expect(second.get_by_role("heading", name="Current plan")).to_have_count(0)
    expect(second.locator("#summary")).to_have_value("Unsent office correction")
    capture(second, "changed-office")
    with second.expect_popup() as tab:
        second.get_by_role("link", name="Open the saved plan in a new tab").click()
    expect(tab.value.locator("#customer-summary")).to_contain_text(revised)
    tab.value.close()
    expect(second.locator("#summary")).to_have_value("Unsent office correction")
    second.close()
    tech.evaluate("navigator.clipboard.writeText('unchanged')")
    copy.click()
    expect(tech.get_by_text("Nothing copied", exact=False)).to_be_visible()
    expect(tech.get_by_text(revised, exact=False)).to_be_visible()
    assert tech.evaluate("navigator.clipboard.readText()") == "unchanged"
    capture(tech, "changed-promise")
    copy.click()
    expect(tech.get_by_text("Customer update copied", exact=True)).to_be_visible()
    message = tech.evaluate("navigator.clipboard.readText()")
    assert revised in message and updated not in message, message
    expect(dispatcher.locator("#customer-summary")).to_have_text(message)


def copy_office_after_customer(tech, customer, private_check, screen):
    # Copying office notes replaces the customer text. Dismissing the
    # preview must not leave a customer success message on that screen.
    expect(tech.get_by_text("Customer update copied", exact=True)).to_be_visible()
    assert tech.evaluate("navigator.clipboard.readText()") == customer
    assert private_check not in customer
    office_button = tech.get_by_role("button", name="Copy office notes", exact=True)
    expect(office_button).to_have_count(1)
    # An interrupted office check must supersede the customer success
    # without putting office details on the clipboard.
    path = "**/v1/fix-records/*"

    def unavailable(route):
        route.fulfill(status=503, json={"code": "unavailable"})

    tech.route(path, unavailable)
    office_button.click()
    expect(tech.get_by_text("Nothing copied. Couldn’t check", exact=False)).to_be_visible()
    expect(tech.get_by_text("Customer update copied", exact=True)).to_have_count(0)
    assert tech.evaluate("navigator.clipboard.readText()") == customer
    tech.unroute(path, unavailable)
    office_button.click()
    expect(tech.get_by_text("Office notes copied", exact=True)).to_be_visible()
    expect(tech.get_by_text("Nothing copied.", exact=False)).to_have_count(0)
    notes = tech.evaluate("navigator.clipboard.readText()")
    assert private_check in notes
    expect(tech.get_by_test_id("copied-summary")).to_have_text(notes)
    capture(tech, "office-copy-" + screen)
    tech.get_by_role("button", name="View repair", exact=True).click()
    expect(tech.get_by_test_id("copied-summary")).to_have_count(0)
    expect(tech.get_by_text("Customer update copied", exact=True)).to_have_count(0)
    assert tech.evaluate("navigator.clipboard.readText()") == notes


def complete_return(tech, dispatcher, job):
    tech.get_by_role("button", name="Close out with what I found", exact=True).click()
    cause = tech.get_by_test_id("fix-root-cause")
    work = tech.get_by_test_id("fix-action")
    verification = tech.get_by_test_id("fix-verification")
    expect(work).to_have_accessible_description(re.compile("customer update.*Codes & notes"))
    for entry in (cause, work, verification):
        expect(entry).to_have_value("")
    root = "Display cable came loose"
    done = "Refitted the display cable and replaced the fasteners"
    check = "Screen and fan worked on the return visit"
    cause.fill(root)
    work.fill(done)
    work.scroll_into_view_if_needed()
    capture(tech, "work-audience")
    expect(tech.get_by_test_id("service-restored")).not_to_be_checked()
    tech.get_by_test_id("submit-fix").click()
    expect(tech.get_by_text("Choose the service result for this visit.", exact=True)).to_be_visible()
    tech.get_by_test_id("service-unverified").click()
    verification.fill("Site locked. No test possible.")
    plan = tech.get_by_role("button", name="Plan a follow-up", exact=True)
    plan.scroll_into_view_if_needed()
    capture(tech, "leave-open")
    plan.click()
    expect(tech).to_have_url(base + "/job/" + job + "/follow-up")
    expect(tech.get_by_text("Waiting for a part · Morgan Jacobs", exact=True)).to_be_visible()
    assert not exported(dispatcher, job)["fix_id"]
    tech.go_back()
    expect(cause).to_have_value(root)
    expect(work).to_have_value(done)
    expect(verification).to_have_value("Site locked. No test possible.")
    tech.get_by_test_id("service-restored").click()
    expect(verification).to_have_value("", timeout=2500)
    expect(plan).to_have_count(0)
    tech.get_by_test_id("submit-fix").click()
    expect(verification).to_be_focused()
    conflicts = ["Not tested, site locked", "Test failed.", "Unit still not working."]
    for statement in conflicts:
        verification.fill(statement)
        tech.get_by_test_id("submit-fix").click()
        expect(verification).to_be_focused()
        expect(verification).to_have_attribute("aria-invalid", "true")
        expect(work).to_have_value(done)
    capture(tech, "inconsistent-check")
    assert not exported(dispatcher, job)["fix_id"]
    verification.fill(check)
    tech.get_by_role("button", name=re.compile("^Codes & notes")).click()
    notes = tech.get_by_label("Service notes", exact=True)
    expect(notes).to_have_accessible_description(re.compile("team only"))
    internal = "Lead to review the replacement batch"
    notes.fill(internal)
    capture(tech, "notes-audience")
    tech.get_by_role("button", name="Parts", exact=True).click()
    expect(tech.get_by_label("Part number", exact=True)).to_have_count(0)
    tech.get_by_test_id("add-part").click()
    tech.get_by_label("Part number", exact=True).fill("CLIP-2")
    tech.get_by_label("Qty", exact=True).fill("2")
    tech.get_by_test_id("submit-fix").click()
    expect(tech.get_by_test_id("fix-done")).to_contain_text("Job closed")
    capture(tech, "completed")
    copied = copy_after_refusal(tech, "/v1/fix-records/")
    assert done in copied and "working when we checked it" in copied and internal not in copied
    copy_office_after_customer(tech, copied, check, "receipt")
    closed = exported(dispatcher, job)
    assert closed["service_result"] == "restored"
    dispatcher.goto(base + "/admin/fixes/" + closed["fix_id"])
    expect(dispatcher.locator("#customer-summary")).to_have_text(copied)
    expect(dispatcher.locator("#fsm-summary")).to_contain_text(internal)
    assert internal in closed["notes"]
    separate_office_notes(dispatcher, copied)
    assert closed["status"] == "closed" and closed["root_cause"] == root and closed["action"] == done, closed
    assert check in closed["notes"] and closed["confirmed_by"] == "Alex Rivera", closed
    for refused in ["No test possible", *conflicts]:
        assert refused not in str(closed) and refused not in copied
    assert closed["report_count"] == "1" and not closed["visit_result"] and "WRONG-884" not in str(closed)
    [part] = json.loads(closed["parts_used"])
    assert part["part_number"] == "CLIP-2" and part["quantity"] == 2, part
    dispatcher.goto(base + "/admin")
    updates = dispatcher.locator('main a[href="/admin/follow-ups"]')
    expect(updates).to_have_text("Follow-ups 0")
    updates.click()
    expect(dispatcher.locator('a[href="/admin/follow-ups/' + job + '"]')).to_have_count(0)
    print("Human report, post-repair check, two actual parts and retired plan passed", flush=True)
    return closed["fix_id"]


def separate_office_notes(page, customer_text):
    # Simulate an OS clipboard that has accepted a write but not finished.
    # Keep both actions locked until it resolves, in both directions.
    customer = page.get_by_role("button", name="Copy customer update", exact=True)
    office_notes = page.get_by_role("button", name="Copy office notes", exact=True)
    page.evaluate("""() => {
        window.writes = []
        Object.defineProperty(navigator, "clipboard", { configurable: true, value: {
            writeText: text => new Promise(resolve => {
                window.writes.push(text)
                window.finishWrite = resolve
                document.documentElement.dataset.writes = String(window.writes.length)
            })
        }})
    }""")
    try:
        for n, (first, other, label) in enumerate([
            (customer, office_notes, "Customer update copied."),
            (office_notes, customer, "Office notes copied."),
        ], 1):
            first.click()
            expect(page.locator("html")).to_have_attribute("data-writes", str(n))
            expect(first).to_be_disabled()
            expect(other).to_be_disabled()
            other.evaluate("button => button.click()")
            page.evaluate("window.finishWrite()")
            expect(page.locator("[data-copy-status]").filter(has_text=label)).to_be_visible()
            expect(other).to_be_enabled()
        update, notes = page.evaluate("window.writes")
        assert update == customer_text
        assert notes == page.locator("#fsm-summary").inner_text() and notes != update
        expect(page.get_by_text("Customer update copied.", exact=True)).to_have_count(0)
    finally:
        page.evaluate("delete navigator.clipboard")


def review_queue(dispatcher, fix, tech):
    dispatcher.goto(base + "/admin/fixes?reviewed=false")
    dispatcher.get_by_label("Find a repair").fill("OPS-42")
    dispatcher.get_by_role("button", name="Filter fixes").click()
    row = dispatcher.locator("main li").filter(has=dispatcher.locator('a[href="/admin/fixes/' + fix + '"]'))
    for label in ["Awaiting review", "Outcome pending", "OPS-42", "Alex Rivera", "AC2291047",
                  "Check note recorded", "Guidance withheld"]:
        expect(row).to_contain_text(label)
    expect(row).not_to_contain_text("WRONG-884")
    capture(dispatcher, "queue")
    row.get_by_role("link", name="Display cable came loose").click()
    other = dispatcher.context.new_page()
    other.goto(dispatcher.url)
    private_note = "Verified the dated service sheet with the manager."
    team_note = "Compare the display code with the unit label."
    dispatcher.get_by_label("Review minutes").fill("8")
    dispatcher.get_by_label("Note for technicians").fill(team_note)
    dispatcher.get_by_label("Outcome override").select_option("held")
    submit = dispatcher.get_by_role("button", name="Mark reviewed")
    submit.click()
    expect(dispatcher.get_by_role("alert")).to_contain_text("evidence")
    expect(dispatcher.get_by_label("Note for technicians")).to_have_value(team_note)
    dispatcher.get_by_label("Outcome override").select_option("")
    dispatcher.get_by_label("Private review note").fill(private_note)
    submit.click()
    history = dispatcher.get_by_role("region", name="Review history")
    expect(history).to_contain_text(private_note)
    stamp = history.locator("time").first
    at = datetime.fromisoformat(stamp.get_attribute("datetime").replace("Z", "+00:00")).astimezone(timezone.utc)
    expect(stamp).to_have_text(f"{at.day} {at:%b %Y, %H:%M} UTC", timeout=2000)
    expect(history).to_contain_text("8 min")
    other.get_by_label("Private review note").fill("Second review in progress")
    other.get_by_role("button", name="Copy customer update", exact=True).click()
    expect(other.get_by_text("Nothing copied. The report changed.", exact=False)).to_be_visible()
    expect(other.locator("#customer-summary")).to_be_hidden()
    expect(other.locator('[data-copy="#fsm-summary"]:visible')).to_have_count(0)
    expect(other.get_by_role("link", name="Review latest report")).to_have_attribute("href", "/admin/fixes/" + fix)
    expect(other.get_by_label("Private review note")).to_have_value("Second review in progress")
    other.get_by_role("button", name="Mark reviewed").click()
    expect(other.get_by_role("alert")).to_contain_text("changed")
    expect(other.get_by_label("Private review note")).to_have_value("Second review in progress")
    expect(other.get_by_role("region", name="Review history")).to_contain_text(private_note)
    capture(other, "review-conflict")
    other.close()
    dispatcher.goto(base + "/app/fix-records/" + fix)
    expect(dispatcher.locator("main")).to_contain_text(team_note)
    expect(dispatcher.locator("main")).not_to_contain_text(private_note)
    expect(dispatcher.locator("#fsm-summary")).not_to_contain_text(team_note)
    dispatcher.route("**/v1/fix-records/" + fix,
                     lambda route: route.fulfill(status=403, json={"code": "forbidden"}), times=1)
    dispatcher.get_by_role("button", name="Copy office notes", exact=True).click()
    expect(dispatcher.get_by_role("heading", name="Report no longer available")).to_be_visible()
    expect(dispatcher.locator("main")).not_to_contain_text(team_note)
    expect(dispatcher.locator("#customer-summary")).to_have_count(0)
    expect(dispatcher.locator("#fsm-summary")).to_have_count(0)
    # The technician kept the original receipt open during the lead's review.
    tech.bring_to_front()
    tech.evaluate("navigator.clipboard.writeText('unchanged')")
    tech.get_by_role("button", name="Copy customer update", exact=True).click()
    expect(tech.get_by_text("Nothing copied. The report changed.", exact=False)).to_be_visible()
    assert tech.evaluate("navigator.clipboard.readText()") == "unchanged"
    expect(tech.get_by_text("Edit report", exact=True)).to_have_count(0)
    with tech.expect_response("**/v1/fix-records/" + fix, timeout=8000) as latest:
        tech.get_by_role("button", name="View fix record", exact=True).click()
    assert latest.value.json()["team_note"] == team_note and private_note not in latest.value.text()
    expect(tech.get_by_text(team_note, exact=True)).to_be_visible()
    expect(tech.get_by_text(private_note, exact=True)).to_have_count(0)
    expect(tech.get_by_text("Edit report", exact=True)).to_have_count(0)
    expect(tech.get_by_text("Waiting on outcome", exact=True).filter(visible=True)).to_be_visible()
    capture(tech, "field-review")
    tech.get_by_role("button", name="Copy customer update", exact=True).click()
    expect(tech.get_by_text("Customer update copied", exact=True)).to_be_visible()
    copied = tech.evaluate("navigator.clipboard.readText()")
    assert team_note not in copied and private_note not in copied
    copy_office_after_customer(tech, copied, "CLIP-2", "report")
    notes = tech.evaluate("navigator.clipboard.readText()")
    tech.go_back()
    expect(tech.get_by_test_id("fix-done")).to_be_visible()
    expect(tech.get_by_text("Nothing copied.", exact=False)).to_have_count(0)
    expect(tech.get_by_text("Edit report", exact=True)).to_have_count(0)
    assert tech.evaluate("navigator.clipboard.readText()") == notes
    capture(tech, "reviewed-receipt")
    dispatcher.goto(base + "/admin/fixes?reviewed=true&outcome=pending&q=OPS-42")
    expect(row).to_contain_text("Reviewed by")
    expect(row).to_contain_text("Outcome pending")
    capture(dispatcher, "reviewed")
    print("Review state, guidance warning and outcome remain distinct", flush=True)


def reopen(dispatcher, job, fix):
    dispatcher.goto(base + "/admin/jobs/" + job)
    dispatcher.locator("#reopen-reason").fill("The same display failed again")
    kind = dispatcher.get_by_label("What happened?")
    expect(kind).to_have_value("")
    dispatcher.get_by_role("button", name="Reopen job").click()
    assert not kind.evaluate("(select) => select.validity.valid")
    kind.select_option("same_fault")
    dispatcher.get_by_role("button", name="Reopen job").click()
    expect(dispatcher.locator("#reopen-reason")).to_have_count(0)
    current = exported(dispatcher, job)
    assert current["status"] == "in_progress" and current["report_count"] == "1", current
    assert not current["fix_id"] and not current["action"] and not current["visit_result"] and not current["service_result"], current
    record = dispatcher.request.get(base + "/v1/fix-records/" + fix)
    assert record.ok and record.json()["outcome"] == "callback", record.status
    assert record.json()["current_for_job"] is False
    dispatcher.goto(base + "/admin/fixes/" + fix)
    expect(dispatcher.get_by_text("Earlier visit.", exact=True)).to_be_visible()
    expect(dispatcher.locator("#customer-summary")).to_have_count(0)
    expect(dispatcher.get_by_role("button", name="Copy customer update")).to_have_count(0)
    expect(dispatcher.locator("#fsm-summary")).to_contain_text("Refitted the display cable")
    capture(dispatcher, "reopened-history")
    print("Same-fault reopening retained the prior report as a callback", flush=True)
    return record.json()


def compare_visits(page, job, fix):
    confirmed = datetime.fromisoformat(fix["confirmed_at"].replace("Z", "+00:00"))
    start = (confirmed - timedelta(hours=1)).isoformat()
    today = datetime.now(timezone.utc).date().isoformat()
    page.goto(base + "/admin/exports")
    page.get_by_role("link", name="Compare service visits").click(timeout=3000)
    template = page.get_by_role("link", name="Download visit template")
    expect(template).to_be_visible()
    header = page.request.get(base + template.get_attribute("href"))
    assert header.ok and "no-store" in header.headers["cache-control"]
    body = header.text() + f"V1,OPS-42,AR-48-FIELD,{start},{fix['confirmed_at']},Fan,complex,yes,,unknown\n"
    body += f"V2,NO-APP,OTHER,{start},,Fan,routine,yes,,unknown\n"
    invalid = body.replace("V2,", "V1,")
    assert page.request.post(base + "/admin/visits", multipart={"_csrf": "incorrect"}).status == 403
    page.get_by_label("Visits from").fill(start[:10])
    page.get_by_label("Visits through").fill(today)
    page.get_by_label("History through").fill(today)
    page.get_by_label("Expected eligible visits").fill("2")

    def upload(data):
        page.get_by_label("Visit CSV").set_input_files({
            "name": "service.csv", "mimeType": "text/csv", "buffer": data.encode(),
        })
        page.get_by_role("button", name="Compare visits").click()

    upload(invalid)
    expect(page.get_by_role("alert")).to_contain_text("Row 3")
    expect(page.get_by_label("Expected eligible visits")).to_have_value("2")
    expect(page.get_by_role("link", name="Download comparison CSV")).to_have_count(0)
    capture(page, "visits-invalid")
    upload(body)
    expect(page.get_by_role("heading", name="Visit comparison")).to_be_visible()
    expect(page.locator("main")).to_contain_text("History incomplete")
    expect(page.locator("main")).not_to_contain_text("Verified the dated service sheet")
    with page.expect_download() as file:
        page.get_by_role("link", name="Download comparison CSV").click()
    with file.value.path().open(encoding="utf-8-sig", newline="") as stream:
        rows = list(csv.DictReader(stream))
    first, skipped = [r for r in rows if r["kind"] == "visit"]
    assert first["source_sha256"] == hashlib.sha256(body.encode()).hexdigest()
    assert first["job_id"] == job and first["report_ids"] == fix["id"]
    assert first["review_minutes"] == "8" and first["lead_requests"] == "1", first
    assert first["related_30"] == "return_recorded" and first["mature_30"] == "false", first
    assert skipped["activity"] == "external_only" and skipped["eligible_in_file"] == "2"
    assert any(r["kind"] == "reopening" and r["return_of"] == "V1" for r in rows)
    capture(page, "visits")
    page.set_viewport_size({"width": 320, "height": 568})
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
    capture(page, "visits-small")
    print("Service file, refused duplicates, external visit, review time and dated callback agree", flush=True)
    page.get_by_role("link", name="Compare another file").click()
    long_file = header.text() + "".join(
        f"V{i},W{i},U{i},2025-09-01T01:00:00Z,2025-09-01T02:00:00Z,Fan,routine,yes,,unknown\n"
        for i in range(5000))
    page.get_by_label("Visits from").fill("2025-09-01")
    page.get_by_label("Visits through").fill("2025-09-01")
    page.get_by_label("History through").fill("2025-12-01")
    page.get_by_label("Expected eligible visits").fill("5000")
    page.get_by_role("checkbox", name="I checked").check()
    upload(long_file)
    expect(page.locator("main")).to_contain_text("5000 of 5000")
    with page.expect_download(timeout=12000) as download:
        page.get_by_role("link", name="Download comparison CSV").click()
    with download.value.path().open(encoding="utf-8-sig", newline="") as stream:
        cases = [row for row in csv.DictReader(stream) if row["kind"] == "visit"]
    assert len(cases) == 5000 and cases[-1]["visit_ref"] == "V4999"
    assert all(row["related_90"] == "none_recorded" for row in cases)
    print("5000 eligible visits survived comparison and download", flush=True)


def invite_crew(page):
    page.goto(base + "/admin")
    page.get_by_role("link", name="Start company setup", exact=True).click()
    expect(page.locator("main")).to_contain_text("No units yet")
    capture(page, "first-company")
    page.get_by_role("link", name="Invite a lead and a technician").click()
    for name, email, role in [("River Lee", "river@example.test", "lead"), ("Casey Evans", "casey@example.test", "tech")]:
        page.get_by_text("Invite user", exact=True).click()
        page.locator("#invite-name").fill(name)
        page.locator("#invite-email").fill(email)
        page.locator('details[open] select[name="role"]').select_option(role)
        page.get_by_role("button", name="Send invite").click()
        expect(page.get_by_text(name, exact=True)).to_be_visible()
    capture(page, "first-crew")


def first_model(page):
    page.goto(base + "/admin/setup")
    page.get_by_role("link", name="Check model families").click()
    page.get_by_text("Add equipment model", exact=True).click()
    page.get_by_label("Manufacturer", exact=True).fill("Polar Test")
    page.get_by_label("Model family", exact=True).fill("Workshop")
    page.get_by_label("Model number prefix", exact=True).fill("PT-7")
    page.get_by_label("Example model number", exact=True).fill("PT-714")
    page.get_by_role("button", name="Check example").click()
    expect(page.get_by_role("status")).to_contain_text("PT-714 matches PT-7")
    page.get_by_role("button", name="Add model", exact=True).click()
    expect(page.get_by_role("checkbox", name="Polar Test Workshop", exact=True)).to_be_checked()


def first_manual(page):
    page.get_by_label("PDF", exact=True).set_input_files({
        "name": "workshop.pdf", "mimeType": "application/pdf", "buffer": base64.b64decode(day["upload_pdf"]),
    })
    page.get_by_label("Title", exact=True).fill("Workshop service · Revision B")
    capture(page, "first-upload")
    page.get_by_role("button", name="Upload and process", exact=True).click()
    expect(page.locator("#manual-progress [role=status]")).to_have_text("ready", timeout=45000)
    capture(page, "fresh-ready")


def template_rows(page, label, records):
    page.goto(base + "/admin/imports")
    with page.expect_download() as download:
        page.get_by_role("link", name=label + " template").click()
    header = download.value.path().read_text(encoding="utf-8-sig").splitlines()[0]
    output = io.StringIO()
    writer = csv.writer(output)
    writer.writerow(next(csv.reader([header])))
    writer.writerows(records)
    return output.getvalue().encode()


def first_import(page, kind, label, row):
    upload(page, template_rows(page, label, [row]), kind)
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"), kind
    count(page, "Would create", 1)
    count(page, "Rejected", 0)
    page.get_by_role("button", name="Apply valid rows").click()
    expect(page.locator("main [role=status]")).to_have_text("Completed")
    count(page, "Created", 1)
    if kind != "jobs":
        following = "assets" if kind == "sites" else "jobs"
        page.get_by_role("link", name=re.compile("^Next, import")).click()
        expect(page.locator("#import-kind")).to_have_value(following, timeout=3000)
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"), following


def first_report(tech, job):
    row = tech.get_by_test_id("job-" + job)
    expect(row).to_contain_text("WO-007")
    row.click()
    expect(tech.get_by_test_id("job-primary")).to_be_visible()
    capture(tech, "first-unit")
    tech.get_by_role("button", name=re.compile("^Service manual")).click()
    expect(tech.get_by_test_id("manual-model")).to_contain_text("Polar Test PT-714")
    expect(tech.get_by_role("button", name="Open Workshop service · Revision B", exact=True)).to_be_visible()
    tech.context.set_offline(True)
    tech.get_by_role("button", name="Specifications, page 1", exact=True).click()
    expect(tech.get_by_text("Showing page text offline.")).to_be_visible()
    expect(tech.get_by_text("Synthetic duct manual", exact=True)).to_be_visible()
    capture(tech, "first-offline-page")
    tech.get_by_role("button", name="Done reading", exact=True).click()
    expect(tech.get_by_test_id("manual-model")).to_be_visible()
    tech.get_by_role("button", name="Back", exact=True).click()
    tech.get_by_role("button", name="Close without diagnosis", exact=True).click()
    tech.get_by_test_id("fix-root-cause").fill("Loose cover")
    tech.get_by_test_id("fix-action").fill("Secured panel")
    tech.get_by_test_id("service-unverified").click()
    tech.get_by_test_id("fix-verification").fill("Site closed before restart")
    tech.get_by_role("button", name="Plan a follow-up", exact=True).click()
    expect(tech).to_have_url(base + "/job/" + job + "/follow-up")
    expect(tech.get_by_text("Draft only.", exact=False)).to_be_visible()
    tech.go_back()
    expect(tech.get_by_test_id("fix-verification")).to_have_value("Site closed before restart")
    tech.get_by_test_id("submit-fix").click()
    receipt = tech.get_by_test_id("fix-done")
    expect(receipt).to_contain_text("Saved on this phone")
    expect(tech.get_by_role("button", name="Copy customer update", exact=True)).to_have_count(0)
    capture(tech, "first-report-waiting")
    tech.context.set_offline(False)
    expect(receipt).to_contain_text("Job closed")
    expect(tech.get_by_text("unable to verify service", exact=False)).to_be_visible()
    capture(tech, "first-report-sent")


def field_web_plan(browser, admin, job):
    # The new tab inherits the context size. Resizing an open popup can
    # block the Firefox driver before it reaches the form.
    tech = office(browser, "casey@example.test", compact=True)
    url = base + "/app/jobs/" + job
    office_url = base + "/admin/follow-ups/" + job
    assert tech.request.get(office_url).status == 403
    assert tech.request.get(base + "/app/jobs/" + day["diagnose_job"] + "/follow-up").status == 404
    tech.goto(url)
    expect(tech.get_by_role("link", name="Visit follow-up")).to_have_attribute("href", "/app/jobs/" + job + "/follow-up")
    tech.get_by_role("link", name="Close without diagnosis").click()
    expect(tech.locator("#fix-action")).to_have_accessible_description(re.compile("customer update.*Notes"))
    expect(tech.locator("#fix-notes")).to_have_accessible_description(re.compile("team only"))
    tech.locator("#fix-action").fill("My unsubmitted report")
    result = tech.locator("#fix-result")
    result.select_option("unverified")
    tech.locator("#fix-reason").fill("No test possible.")
    result.select_option("restored")
    expect(tech.locator("#fix-reason")).to_be_hidden()
    expect(tech.locator("#fix-test")).to_be_visible()
    expect(tech.locator("#fix-test")).to_have_value("")
    result.select_option("unverified")
    expect(tech.locator("#fix-reason")).to_have_value("No test possible.")
    with tech.context.expect_page() as opened:
        tech.get_by_role("link", name="Plan a follow-up").click()
    plan = opened.value
    expect(plan).to_have_url(url + "/follow-up")
    assert plan.evaluate("innerWidth") == 320
    expect(plan.get_by_role("link", name="All follow-ups")).to_have_count(0)
    assert plan.request.post(plan.url, form={"_csrf": "invalid"}).status == 403
    admin.goto(office_url)
    due = (datetime.now(timezone.utc) + timedelta(days=1)).date().isoformat()
    for page, message, date in [(admin, "Old office draft", due), (plan, "Waiting to test", "2000-01-01")]:
        page.locator("#result").select_option("unable_to_verify")
        page.locator("#summary").fill(message)
        page.locator("#next-action").fill("Arrange access")
        page.locator("#update-by").fill(date)
    save = plan.get_by_role("button", name="Save follow-up")
    save.click()
    expect(plan.get_by_role("alert")).to_contain_text("Choose today or a later date")
    expect(plan.locator("#summary")).to_have_value("Waiting to test")
    expect(plan.locator("#customer-summary")).to_have_count(0)
    plan.locator("#update-by").fill(due)
    save.click()
    expect(plan.locator("#customer-summary")).to_contain_text("Waiting to test")
    expect(plan.locator("#customer-summary")).not_to_contain_text("My unsubmitted report")
    assert plan.evaluate("document.documentElement.scrollWidth <= innerWidth")
    capture(plan, "first-web-plan")
    admin.get_by_role("button", name="Save follow-up").click()
    expect(admin.get_by_role("alert")).to_contain_text("job changed")
    expect(admin.locator("#summary")).to_have_value("Old office draft")
    expect(admin.locator("#customer-summary")).to_have_text(plan.locator("#customer-summary").inner_text())
    capture(admin, "first-plan-conflict")
    # A permission change is authoritative. Even the editable copy and
    # the list of other employees must disappear if this job is withdrawn.
    plan.locator("#summary").fill("Private technician edit")
    plan.route("**/v1/jobs/" + job + "/follow-up",
               lambda route: route.fulfill(status=404, json={"code": "not_found"}), times=1)
    plan.get_by_role("button", name="Copy customer update").click()
    expect(plan.get_by_role("heading", name="Follow-up no longer available")).to_be_visible()
    for field in ["#owner", "#summary", "#next-action", "#customer-summary"]:
        expect(plan.locator(field)).to_have_count(0)
    capture(plan, "withdrawn-plan")
    plan.close()
    expect(tech.locator("#fix-action")).to_have_value("My unsubmitted report")
    workspace_history(tech, job)
    tech.context.close()
    print("Technician web plan, invalid date recovery and stale office draft passed", flush=True)


def workspace_history(tech, job):
    jobs = tech.context.new_page()
    jobs.goto(base + "/app/jobs")
    # Include a snapshot from a previous build.
    jobs.evaluate("sessionStorage.setItem('htmx-history-cache', '[]')")
    jobs.reload()
    assigned = jobs.locator('a[href="/app/jobs/' + job + '"]')
    expect(assigned).to_be_visible()
    issue = jobs.get_by_label("Reported fault", exact=True)
    issue.fill("Panel rattles on startup")
    tabs = jobs.get_by_role("navigation", name="Job status")
    tabs.get_by_role("link", name="Closed", exact=True).click()
    expect(assigned).to_have_count(0)
    # Cached HTMX snapshots used to contain job details and form tokens.
    for key in ["htmx-history-cache", "htmx-current-path-for-history"]:
        assert not jobs.evaluate("key => sessionStorage.getItem(key)", key)
    jobs.go_back()
    expect(assigned).to_be_visible()
    expect(jobs.get_by_role("navigation", name="Workspace")).to_be_visible()
    expect(issue).to_have_value("Panel rattles on startup")
    jobs.go_forward()
    expect(tabs.locator('[aria-current="page"]')).to_have_text("Closed")
    expect(issue).to_have_value("Panel rattles on startup")
    jobs.go_back()
    expect(assigned).to_be_visible()
    expect(issue).to_have_value("Panel rattles on startup")
    # Opening a login tab is not a sign-out. Preserve the report until
    # the server confirms that the browser no longer owns this session.
    tech.route("**/v1/me", lambda route: route.fulfill(status=503), times=1)
    with tech.expect_response("**/v1/me") as check:
        tech.evaluate("window.dispatchEvent(new Event('online'))")
    assert check.value.status == 503
    expect(tech.locator("#fix-action")).to_have_value("My unsubmitted report")
    account = tech.context.new_page()
    account.goto(base + "/app/sign-in")
    expect(tech.locator("#fix-action")).to_have_value("My unsubmitted report")
    # Sign in to the other company from the same browser. A successful
    # session check alone cannot authorize the previous company's page.
    email = "morgan@example.test"
    account.locator("#email").fill(email)
    account.get_by_role("button", name="Send code", exact=True).click()
    expect(account.locator("#code")).to_be_visible()
    account.locator("#code").fill(code(account.context, email))
    account.get_by_role("button", name="Sign in", exact=True).click()
    expect(account.get_by_role("navigation", name="Workspace")).to_be_visible()
    expect(tech).to_have_url(base + "/app/jobs")
    expect(tech.locator("#fix-action")).to_have_count(0)
    expect(assigned).to_have_count(0)
    account.goto(base + "/app/me")
    account.get_by_role("button", name="Sign out", exact=True).click()
    for tab in [account, tech, jobs]:
        expect(tab.locator("#email")).to_be_visible(timeout=6000)
        expect(tab.locator("#fix-action, #jobs-list")).to_have_count(0)
    capture(tech, "signed-out-peer")


def first_company(browser, errors):
    admin = office(browser, "first@example.test")
    admin.on("pageerror", lambda err: errors.append(str(err)))
    invite_crew(admin)
    lead = office(browser, "river@example.test")
    lead.on("pageerror", lambda err: errors.append(str(err)))
    admin.goto(base + "/admin/setup")
    expect(admin.locator("#manual-gaps")).to_contain_text("Manual owner · First admin")
    people = admin.get_by_label("Responsible for missing manuals", exact=True)
    expect(people).not_to_contain_text("Casey Evans")
    expect(people).not_to_contain_text("Morgan Jacobs")
    stale = admin.context.new_page()
    stale.goto(base + "/admin/setup")
    url = base + "/admin/setup/manual-owner"
    assert admin.request.post(url, form={"_csrf": "invalid"}).status == 403
    river = people.locator("option").filter(has_text="River Lee")
    people.select_option(value=river.get_attribute("value", timeout=3500))
    admin.get_by_role("button", name="Save manual owner").click()
    expect(admin.locator("#manual-gaps")).to_contain_text("Manual owner · River Lee")
    stale.get_by_role("button", name="Save manual owner").click()
    expect(stale.get_by_role("alert")).to_contain_text("owner changed")
    expect(stale.locator("#manual-gaps")).to_contain_text("Manual owner · River Lee")
    stale.close()
    lead.goto(base + "/admin/setup")
    expect(lead.locator("#manual-gaps")).to_contain_text("Manual owner · River Lee")
    expect(lead.get_by_role("button", name="Save manual owner")).to_have_count(0)
    token = lead.locator('meta[name="csrf-token"]').get_attribute("content")
    assert lead.request.post(url, form={"_csrf": token}).status == 403
    capture(admin, "first-owner")
    imports = admin.get_by_role("link", name="Download templates and preview CSV files").bounding_box()
    coverage = admin.get_by_role("link", name="Check unit coverage").bounding_box()
    assert coverage["x"] >= imports["x"] + imports["width"] + 8 or coverage["y"] >= imports["y"] + imports["height"]
    tech = phone(browser, "casey@example.test", errors)
    empty = tech.get_by_test_id("jobs-empty")
    with tech.expect_response(re.compile(r"/v1/jobs\?.*view=day")) as refresh:
        empty.get_by_role("button", name="Refresh assignments").click()
    assert refresh.value.ok
    expect(empty.get_by_role("button", name="Create a job")).to_be_in_viewport(ratio=0.98)
    capture(tech, "first-empty")
    tech.get_by_role("tab", name="Library").click()
    expect(tech.get_by_text("Your team hasn’t added any manuals yet")).to_be_visible()
    expect(tech.get_by_text("Ask River Lee to add a missing manual.")).to_be_visible()
    if shots:
        tech.wait_for_function("document.getAnimations().every(a => a.playState !== 'running' || !isFinite(a.effect.getComputedTiming().endTime))")
        capture(tech, "first-contact")
    first_model(lead)
    first_manual(lead)
    admin.set_viewport_size({"width": 320, "height": 568})
    first_import(admin, "sites", "Sites", ["SITE-1", "Workshop annex", "21 Example Road"])
    asset = ["UNIT-7", "SITE-1", "Polar Test", "PT-714", "A018", "R-410A", ""]
    preview = template_rows(admin, "Assets", [
        asset, ["UNIT-8", *asset[1:]], ["UNIT-9", *asset[1:4], "", "", ""],
    ])
    upload(admin, preview, "assets")
    count(admin, "Rejected", 1)
    count(admin, "Without a serial number", 1)
    expect(admin.locator("main")).to_contain_text("Check CSV row 4.")
    assert admin.evaluate("document.documentElement.scrollWidth <= innerWidth")
    capture(admin, "first-serial-warning")
    expect(admin.locator("p").filter(has_text="Check CSV row 4.")).to_be_in_viewport(ratio=1, timeout=1500)
    first_import(admin, "assets", "Assets", asset)
    admin.goto(base + "/admin/setup")
    admin.get_by_role("link", name="Check manuals for Workshop", exact=True).click()
    expect(admin.locator("#manual-list")).to_contain_text("Workshop service · Revision B")
    expect(admin.locator("#manual-list")).not_to_contain_text(day["document_title"])
    capture(admin, "first-coverage")
    opened_day = (datetime.now(timezone.utc) - timedelta(days=1)).date().isoformat()
    first_import(admin, "jobs", "Work orders", ["WO-007", "UNIT-7", opened_day, "", "Rattling panel", "", "casey@example.test"])
    [opened] = export_jobs(admin)
    assert opened["external_ref"] == "WO-007" and opened["asset_external_ref"] == "UNIT-7"
    assert opened["opened_at"] == opened_day + "T00:00:00+02:00", opened["opened_at"]
    field_web_plan(browser, admin, opened["job_id"])
    with tech.expect_response(re.compile(r"/v1/jobs\?.*view=day")) as assigned:
        tech.get_by_role("tab", name="Day").click()
    assert assigned.value.ok
    first_report(tech, opened["job_id"])
    [closed] = export_jobs(admin)
    assert closed["job_id"] == opened["job_id"] and closed["assigned_email"] == "casey@example.test"
    assert closed["report_count"] == "1" and closed["service_result"] == "unverified"
    assert closed["action"] == "Secured panel" and "Site closed before restart" in closed["notes"]
    for tab in [tech, lead, admin]:
        tab.context.close()
    print("Empty company, invitations, PDF upload, three imports, offline page and confirmed export passed", flush=True)


def unsafe_skip(tech):
    # The regular scripted model repeats a measurement on a skip. An explicit
    # risk must be handled locally and by the server before generation.
    assert tech.request.post(base + "/__e2e/assistant?normal=1").ok
    tech.goto(base + "/")
    tech.get_by_test_id("job-" + day["diagnose_job"]).click()
    tech.get_by_test_id("job-primary").click()
    tech.get_by_test_id("start-session").click()
    expect(tech.get_by_test_id("enter-reading")).to_be_visible()
    disputed = tech.get_by_test_id("step-title").inner_text()
    visit = tech.url.split("/session/")[1].split("?")[0]
    tech.get_by_test_id("session-menu").click()
    tech.get_by_test_id("menu-feedback").click()
    tech.get_by_test_id("feedback-unsafe_suggestion").click()
    expect(tech.get_by_role("switch")).to_have_count(0)
    expect(tech.get_by_test_id("feedback-submit")).to_contain_text("Stop guided checks")
    tech.get_by_test_id("feedback").get_by_role("button", name="Close sheet").click()
    tech.context.set_offline(True)
    tech.get_by_test_id("cannot-check").click()
    tech.get_by_test_id("skip-no_tool").click()
    expect(tech.get_by_test_id("skip-submit")).to_contain_text("Skip step")
    tech.get_by_test_id("skip-unsafe").click()
    stop = tech.get_by_test_id("skip-submit")
    expect(stop).to_contain_text("Stop guided checks")
    capture(tech, "safety-confirm")
    stop.click()

    def held():
        expect(tech.get_by_test_id("step-title")).to_have_text("Safety concern reported")
        expect(tech.get_by_text(disputed, exact=True)).to_have_count(0)
        expect(tech.get_by_test_id("enter-reading")).to_have_count(0)
        expect(tech.get_by_test_id("ask-lead")).to_be_visible()
        expect(tech.get_by_role("button", name="Plan a follow-up", exact=True)).to_be_visible()
        expect(tech.get_by_text("Close out with what I found", exact=True)).to_be_visible()
        expect(tech.get_by_test_id("hypothesis-pill")).to_have_count(0)

    held()
    capture(tech, "safety-offline")
    with tech.expect_response(lambda r: r.url.endswith("/v1/sync") and r.status == 200):
        tech.context.set_offline(False)
    tech.reload()
    held()
    token = tech.evaluate("localStorage.getItem('dd.token')")
    log = tech.request.get(base + "/v1/sessions/" + visit, headers={"Authorization": "Bearer " + token})
    assert log.ok, log.status
    events = log.json()["events"]
    assert [e["kind"] for e in events] == ["symptom", "step_card", "skip", "step_card"]
    assert events[2]["payload"]["reason"] == "unsafe"
    assert events[-1]["payload"]["validation"]["technician_stopped"]
    assert disputed not in log.text()
    capture(tech, "safety-synced")
    tech.get_by_text("Close out with what I found", exact=True).click()
    expect(tech.get_by_text("Guided checks stopped", exact=True)).to_be_visible()
    expect(tech.get_by_test_id("fix-action")).to_have_value("")
    expect(tech.get_by_placeholder(re.compile("capacitor", re.I))).to_have_count(0)
    capture(tech, "safety-close")
    tech.get_by_test_id("fix-action").fill("Sent photos to the lead")
    expect(tech.get_by_test_id("repair-draft-status")).to_contain_text("Draft saved")
    tech.go_back()
    tech.get_by_test_id("session-menu").click()
    tech.get_by_test_id("menu-abandon").click()
    tech.get_by_test_id("abandon-escalated").click()
    expect(tech.get_by_test_id("abandon-submit")).to_contain_text("Delete draft and end")
    capture(tech, "protect-draft")
    tech.get_by_test_id("abandon").get_by_role("button", name="Close sheet").click()
    tech.get_by_text("Close out with what I found", exact=True).click()
    expect(tech.get_by_test_id("fix-action")).to_have_value("Sent photos to the lead")
    tech.get_by_role("button", name="Plan a follow-up", exact=True).click()
    expect(tech.get_by_role("button", name="Save follow-up", exact=True)).to_be_visible()
    assert "/job/" + day["diagnose_job"] + "/follow-up" in tech.url
    field = office(tech.context.browser, day["tech_email"], compact=True)
    field.goto(base + "/app/sessions/" + visit)
    expect(field.get_by_text(disputed, exact=True)).to_have_count(0)
    expect(field.get_by_role("link", name="Plan a follow-up")).to_have_attribute(
        "href", "/app/jobs/" + day["diagnose_job"] + "/follow-up")
    field.get_by_role("link", name="Write my own report").click()
    expect(field.get_by_text("Guided checks stopped", exact=True)).to_be_visible()
    expect(field.locator("#fix-root-cause")).to_have_value("")
    expect(field.locator("#fix-action")).to_have_value("")
    field.locator("#fix-root-cause").fill("Unconfirmed")
    field.locator("#fix-action").fill("Recorded the concern")
    field.locator("#fix-result").select_option("unverified")
    field.get_by_role("button", name="Confirm and close job").click()
    expect(field.get_by_role("alert")).to_be_visible()
    expect(field.get_by_text("Guided checks stopped", exact=True)).to_be_visible()
    capture(field, "safety-web-close")
    field.goto(base + "/app/sessions/" + visit)
    field.locator("summary", has_text="Abandon diagnosis").click()
    field.locator("#abandon-reason").select_option("escalated")
    field.get_by_role("button", name="Abandon diagnosis").click()
    expect(field.get_by_role("link", name="Review safety report")).to_have_attribute("href", "/app/sessions/" + visit)
    capture(field, "safety-ended-web")
    field.get_by_role("link", name="Review safety report").click()
    expect(field.get_by_text("Original equipment", exact=True)).to_be_visible()
    expect(field.locator("main")).to_contain_text("AC2291047")
    expect(field.get_by_text(disputed, exact=True)).to_have_count(0)
    field.context.close()
    tech.goto(base + "/job/" + day["diagnose_job"])
    report = tech.get_by_role("button", name="Review safety report", exact=True)
    expect(report).to_be_visible()
    capture(tech, "safety-ended-job")
    report.click()
    expect(tech.get_by_text("AC2291047", exact=True).last).to_be_visible()
    expect(tech.get_by_text(disputed, exact=True)).to_have_count(0)
    tech.get_by_role("button", name="Close sheet").click()
    tech.get_by_test_id("job-primary").click()
    expect(report).to_be_visible()
    capture(tech, "safety-restart")
    print("Technician safety stop held offline and after reload", flush=True)


with sync_playwright() as driver:
    browser = driver.chromium.launch(executable_path=os.environ.get("CHROME_BIN") or shutil.which("google-chrome"))
    dispatcher = office(browser, "dispatch@example.test")
    errors = []
    dispatcher.on("pageerror", lambda err: errors.append(str(err)))
    tech = lead = None
    try:
        job = import_jobs(dispatcher)
        protected_links(browser)
        tech = phone(browser, day["tech_email"], errors)
        begin_visit(tech, job)
        request = ask(tech)
        lead = phone(browser, "morgan@example.test", errors)
        answer(tech, lead, request)
        follow_up(tech, dispatcher, job)
        fix = complete_return(tech, dispatcher, job)
        review_queue(dispatcher, fix, tech)
        report = reopen(dispatcher, job, fix)
        first_company(browser, errors)
        # Run the retrospective after both companies have closed their jobs.
        # The second company's work must not appear in the comparison.
        compare_visits(dispatcher, job, report)
        unsafe_skip(tech)
        assert not errors, errors
    finally:
        if errors:
            print("Page errors", errors, flush=True)
        capture(dispatcher, "last-page")
        if tech:
            capture(tech, "last-phone")
        if lead:
            capture(lead, "last-lead")
        browser.close()
