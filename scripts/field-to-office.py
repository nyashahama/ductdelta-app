"""A dispatcher and technician share a work order in an isolated test company."""

import csv
import io
import json
import os
import re
import sys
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


def office(browser, email):
    context = browser.new_context(viewport={"width": 1320, "height": 820})
    auth = base + "/v1/auth/email/"
    assert context.request.post(auth + "start", data={"email": email}).ok
    assert context.request.post(auth + "verify", data={
        "email": email, "code": code(context, email), "client": "web",
    }).ok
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


def upload(page, data):
    page.goto(base + "/admin/imports")
    page.locator("#import-kind").select_option("jobs")
    page.locator("#import-file").set_input_files({
        "name": "work-orders.csv", "mimeType": "text/csv", "buffer": data,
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
    with page.expect_download() as download:
        page.get_by_role("link", name="Work orders template").click()
    fields = download.value.path().read_text(encoding="utf-8-sig").splitlines()[0]
    file = io.StringIO()
    rows = csv.writer(file)
    rows.writerow(next(csv.reader([fields])))
    rows.writerow(["OPS-42", "AR-48-FIELD", "2025-12-16", "", "Fan stopped, verify display", "", day["tech_email"]])
    rows.writerow(["OPS-43", "missing", "2025-12-16", "", "Unknown unit", "", day["tech_email"]])
    data = file.getvalue().encode()
    upload(page, data)
    preview = page.url
    count(page, "Would create", 1)
    count(page, "Rejected", 1)
    report = page.get_by_role("link", name="Download rejected rows").get_attribute("href")
    errors = page.request.get(report)
    assert errors.ok and "asset" in errors.text().lower()
    capture(page, "import-preview")
    assert not any(job["external_ref"] == "OPS-42" for job in export_jobs(page))
    page.goto(preview)
    page.get_by_role("button", name="Apply valid rows").click()
    expect(page.get_by_role("link", name="Check team assignments")).to_be_visible()
    count(page, "Created", 1)
    count(page, "Rejected", 1)
    upload(page, data)
    count(page, "Would create", 0)
    expect(page.get_by_role("button", name="Apply valid rows")).to_have_count(0)
    jobs = [job for job in export_jobs(page) if job["external_ref"] in ("OPS-42", "OPS-43")]
    assert len(jobs) == 1 and jobs[0]["external_ref"] == "OPS-42", jobs
    assert jobs[0]["assigned_email"] == day["tech_email"] and jobs[0]["status"] == "open"
    print("Preview, rejection report, apply, repeat and export passed", flush=True)


with sync_playwright() as driver:
    browser = driver.chromium.launch()
    dispatcher = office(browser, "dispatch@example.test")
    dispatcher.on("pageerror", lambda err: print("Page error", err, flush=True))
    try:
        import_jobs(dispatcher)
        protected_links(browser)
    finally:
        capture(dispatcher, "last-page")
        browser.close()
