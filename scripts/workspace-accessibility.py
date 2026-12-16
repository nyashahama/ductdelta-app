"""Exercise the packaged field and admin pages in Chromium with axe-core."""
import hashlib
import json
import os
from pathlib import Path
import shutil
import sys

from playwright.sync_api import expect, sync_playwright

base = sys.argv[1]
accounts = json.load(sys.stdin)
axe = os.environ["AXE_CORE_JS"]
routes = (
    "/admin", "/admin/help", "/admin/follow-ups",
    "/app/jobs", "/app/library", "/app/me", "/admin/jobs", "/admin/assets",
    "/admin/fixes", "/admin/sites", "/admin/models", "/admin/users",
    "/admin/documents", "/admin/imports", "/admin/exports", "/admin/visits", "/admin/jobs/new", "/admin/setup",
)
issues = []


def audit(page, url):
    response = page.goto(base + url, wait_until="domcontentloaded")
    assert response.status == 200 and page.url == base + url, url
    if os.environ.get("WORKSPACE_SHOTS") and url in routes:
        shots = Path(os.environ["WORKSPACE_SHOTS"])
        shots.mkdir(exist_ok=True, parents=True)
        page.screenshot(path=shots / f"{page.viewport_size['width']}{url.replace('/', '-')}.png")
    page.add_script_tag(path=axe)
    result = page.evaluate("""async () => {
      const {violations} = await axe.run(document, {
        runOnly: {type: 'tag', values: ['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa']},
      });
      return violations.map(v => [v.id, v.nodes.map(n => n.target)]);
    }""")
    if result:
        issues.append((url, result))


def check_page_width(page, route):
    viewport, content, controls = page.evaluate("""() => [
      innerWidth, document.documentElement.scrollWidth,
      [...document.querySelectorAll("main input, main select, main button")]
        .filter(el => el.getBoundingClientRect().right > innerWidth).map(el => el.id || el.tagName)
    ]""")
    assert content == viewport, f"{route} at {viewport}px has {content}px of content, overflowing controls {controls}"


with sync_playwright() as driver:
    browser = driver.chromium.launch(executable_path=os.environ.get("CHROME_BIN") or shutil.which("google-chrome"))
    for (width, height), account in zip([(390, 844), (1440, 900)], accounts, strict=True):
        # Let the test driver inject axe into the browser's page context.
        # Production responses still send their original Content-Security-Policy.
        context = browser.new_context(viewport={"width": width, "height": height}, bypass_csp=True)
        page = context.new_page()
        audit(page, "/app/sign-in")
        reply = context.request.post(base + "/v1/auth/email/verify", data={"email":account["email"], "code":account["code"], "client": "web"})
        assert reply.status == 200
        for route in routes:
            audit(page, route)
            check_page_width(page, route)
            assert page.locator("main").bounding_box()["y"] <= 128, route
            expect(page.get_by_role("navigation", name="Workspace")).to_be_visible()
            if width == 390:
                page.set_viewport_size({"width": 320, "height": height})
                check_page_width(page, route)
                if route in ["/admin", "/admin/help", "/admin/follow-ups", "/admin/setup"]:
                    menu = page.locator(".workspace-menu")
                    summary = menu.locator("summary")
                    summary.click()
                    check_page_width(page, route + " menu")
                    expect(menu.get_by_role("link", name="Company setup")).to_be_visible()
                    page.keyboard.press("Escape")
                    expect(summary).to_be_focused()
                    expect(menu.locator(".menu-links")).to_be_hidden()
                page.set_viewport_size({"width": width, "height": height})
        page.goto(base + "/admin/exports")
        page.locator("main .records a").click()
        detail = page.url.removeprefix(base)
        audit(page, detail)
        checksum = hashlib.sha256(b"Synthetic browser archive").hexdigest()
        expect(page.locator("main code")).to_have_text(checksum)
        expect(page.get_by_role("link", name="Download archive")).to_be_visible()
        check_page_width(page, detail)
        if width == 390:
            page.set_viewport_size({"width": 320, "height": height})
            check_page_width(page, detail)
            page.goto(base + "/admin/imports")
            page.get_by_label("CSV file").set_input_files({
                "name": "annual-maintenance-records.csv",
                "mimeType": "text/csv",
                "buffer": b"external_ref,name\nsite-1,Bench",
            })
            check_page_width(page, "/admin/imports")
            page.set_viewport_size({"width": width, "height": height})
        page.goto(base + "/app/me")
        for label, path in [("Library", "/app/library"), ("CSV imports", "/admin/imports"),
                            ("Data exports", "/admin/exports"), ("Follow-ups", "/admin/follow-ups"),
                            ("Lead inbox", "/admin/help"), ("Company setup", "/admin/setup")]:
            nav = page.get_by_role("navigation", name="Workspace")
            link = nav.get_by_role("link", name=label, exact=True)
            for _ in range(32):
                page.keyboard.press("Tab")
                if nav.locator("summary:focus").count():
                    page.keyboard.press("Enter")
                    check_page_width(page, "Workspace menu")
                if link.is_visible() and link.evaluate("element => element === document.activeElement"):
                    break
            expect(link).to_be_focused()
            page.keyboard.press("Enter")
            expect(page).to_have_url(base + path)
        page.goto(base + "/admin/assets")
        page.get_by_label("Model, serial, or site").fill("Bench")
        page.get_by_role("button", name="Search assets").click()
        page.get_by_role("link", name="Fixture Bench at Synthetic shop", exact=False).click()
        serial = "BENCH-" + str(width)
        page.get_by_label("Serial number").fill(serial)
        page.get_by_role("button", name="Save asset").click()
        expect(page.get_by_label("Serial number")).to_have_value(serial)
        page.reload()
        expect(page.get_by_label("Serial number")).to_have_value(serial)
        # Use a separate lead for the dispatch flow under the real per-user limits.
        context.close()
        context = browser.new_context(viewport={"width": width, "height": height}, bypass_csp=True)
        page = context.new_page()
        assert context.request.post(base + "/v1/auth/email/verify", data={
            "email": account["lead"], "code": account["leadCode"], "client": "web"
        }).status == 200
        page.goto(base + "/admin/models")
        page.get_by_text("Add equipment model", exact=True).click()
        page.get_by_label("Manufacturer", exact=True).fill("Fixture")
        page.get_by_label("Model family", exact=True).fill("Workshop")
        page.get_by_label("Model number prefix", exact=True).fill("Be.")
        page.get_by_label("Example model number", exact=True).fill("Bench")
        page.get_by_role("button", name="Check example").click()
        expect(page.get_by_role("alert")).to_contain_text("does not start")
        page.get_by_label("Model number prefix", exact=True).fill("ben")
        page.get_by_role("button", name="Check example").click()
        expect(page.get_by_role("status")).to_contain_text("Bench matches BEN")
        page.get_by_role("button", name="Add model", exact=True).click()
        family = page.get_by_role("checkbox", name="Fixture Workshop", exact=True)
        expect(family).to_be_checked(timeout=4000)
        page.get_by_label("Find model", exact=True).fill("unknown")
        page.get_by_role("button", name="Find models", exact=True).click()
        expect(page.locator("[data-model-status]")).not_to_be_empty()
        expect(family).to_be_checked()
        check_page_width(page, "/admin/documents/new")
        page.get_by_role("link", name="Check unit coverage", exact=True).click()
        page.get_by_role("link", name="Missing or partial manuals", exact=True).click()
        page.get_by_label("Matching model family").select_option(index=1)
        page.get_by_role("button", name="Link family").click()
        expect(page.get_by_text("Linked family", exact=False)).to_contain_text("Workshop")
        check_page_width(page, "/admin/setup")
        page.get_by_role("link", name="Check manuals for Workshop", exact=True).click(timeout=3500)
        expect(page.get_by_role("heading", name="Manuals for this family")).to_be_visible()
        assert "equipment_model_id=" in page.url
        expect(page.locator("#manual-list")).to_contain_text("No manuals linked to this family.")
        page.get_by_role("link", name="Show all manuals").click()
        assert page.url == base + "/admin/documents"
        page.goto(base + "/admin/jobs")
        page.locator("main").get_by_role("link", name="Create work order").click()
        page.get_by_label("Unit", exact=True).select_option(index=1)
        page.get_by_label("Technician", exact=True).select_option(index=1)
        page.get_by_label("Work order reference").fill("WO-105")
        page.get_by_label("Reported fault").fill("Fan stopped")
        page.get_by_role("button", name="Create and assign").click()
        job_path = page.url.removeprefix(base)
        assert job_path.startswith("/admin/jobs/") and not job_path.endswith("/new"), job_path
        field = browser.new_context()
        assert field.request.post(base + "/v1/auth/email/verify", data={
            "email": account["tech"], "code": account["techCode"], "client": "web"
        }).status == 200
        def workday():
            result = field.request.get(base + "/v1/jobs?view=day&assigned=me&include=details")
            assert result.status == 200
            return [job["external_ref"] for job in result.json()["items"]]
        assert workday() == ["WO-105"]
        expect(page.locator("main")).to_contain_text("Assigned to Avery")
        page.goto(base + "/admin/jobs")
        page.get_by_label("Search team jobs").fill("wo-105")
        page.get_by_role("button", name="Search", exact=True).click()
        work = page.locator("#jobs-list .records")
        expect(work).to_contain_text("Assigned to Avery")
        expect(work).to_contain_text("WO-105")
        expect(work).to_contain_text("Bench")
        page.get_by_role("link", name="Closed", exact=True).click()
        expect(page.locator("#jobs-list")).to_contain_text("No closed jobs")
        expect(page.get_by_label("Search team jobs")).to_have_value("wo-105")
        page.get_by_role("link", name="Open", exact=True).click()
        work.get_by_role("link", name="Fan stopped").click()
        expect(page.locator("main").get_by_role("link", name="Visit follow-up")).to_have_attribute("href", job_path.replace("/jobs/", "/follow-ups/"))
        page.locator("main").get_by_role("link", name="Change assignment").click()
        expect(page).to_have_url(base + job_path + "/assign")
        audit(page, job_path + "/assign")
        check_page_width(page, job_path + "/assign")
        page.get_by_label("Technician", exact=True).select_option(index=2)
        page.get_by_role("button", name="Save assignment").click()
        expect(page).to_have_url(base + job_path)
        expect(page.locator("main")).to_contain_text("Assigned to Jordan")
        assert workday() == []
        field.close()
        context.close()
    browser.close()
if issues:
    raise AssertionError(f"WCAG violations by page: {issues}")
print(f"Passed WCAG axe checks on sign-in and {len(routes) + 1} signed-in pages at 390px and 1440px, CSV import and export checksum at 320px, and keyboard navigation.")
