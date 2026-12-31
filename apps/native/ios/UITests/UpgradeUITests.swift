#if targetEnvironment(simulator)
import XCTest

final class UpgradeUITests: XCTestCase {
    private let app = XCUIApplication(bundleIdentifier: "com.ductdelta.mobile.nativepreview")
    private let note = "Earlier compressor note"

    private func capture(_ name: String) {
        let image = XCTAttachment(
            data: XCUIScreen.main.screenshot().pngRepresentation, uniformTypeIdentifier: "public.png")
        image.name = name
        image.lifetime = .keepAlways
        add(image)
    }

    private func ready(_ label: String, value: String? = nil) -> XCUIElement {
        let button =
            value.map {
                app.buttons.matching(NSPredicate(format: "label == %@ AND value == %@", label, $0)).firstMatch
            } ?? app.buttons[label].firstMatch
        let usable = XCTNSPredicateExpectation(
            predicate: NSPredicate { object, _ in
                guard let element = object as? XCUIElement else { return false }
                return element.exists && element.isEnabled && element.isHittable
            }, object: button)
        XCTAssertEqual(XCTWaiter.wait(for: [usable], timeout: 30), .completed, "Unavailable " + label)
        return button
    }

    private func queueText(_ text: String) -> XCUIElement {
        app.staticTexts.matching(NSPredicate(format: "label ENDSWITH %@", text)).firstMatch
    }

    private func review() {
        app.launch()
        ready("Review earlier work").tap()
        XCTAssertTrue(app.staticTexts["5 changes · 1 draft · 1 attachment"].waitForExistence(timeout: 30))
        XCTAssertFalse(queueText(note).exists)
        XCTAssertFalse(queueText("Private unrelated note").exists)
    }

    private func choose(_ label: String) {
        ready("Move and sync").tap()
        let alert = app.alerts["Move and sync?"]
        XCTAssertTrue(alert.waitForExistence(timeout: 30))
        alert.buttons[label].tap()
    }

    private func checkQueue(_ count: String = "1 needs attention") {
        XCTAssertTrue(app.staticTexts[count].waitForExistence(timeout: 30))
        XCTAssertTrue(queueText(note).waitForExistence(timeout: 30))
        XCTAssertTrue(app.staticTexts["This record changed. Review the latest version before trying again."].exists)
        XCTAssertFalse(queueText("Private unrelated note").exists)
        XCTAssertFalse(app.buttons["Move and sync"].exists)
    }

    private func scrollTo(_ label: String) -> XCUIElement {
        let button = app.buttons[label].firstMatch
        for _ in 0..<7 {
            let visible = button.waitForExistence(timeout: 2)
            if visible && button.isHittable { break }
            if visible && button.frame.midY < app.frame.midY {
                app.swipeDown(velocity: .slow)
            } else {
                app.swipeUp(velocity: .slow)
            }
        }
        return ready(label)
    }

    private func reviewPhoto() {
        scrollTo("Review visit photo").tap()
        let image = scrollTo("Open full image")
        capture("72-review-upload")
        image.tap()
        ready("Zoom in").tap()
        capture("73-zoom-upload")
        ready("Done").tap()
        scrollTo("Try again").tap()
        // The other refused job must survive the photo’s successful retry.
        let sent = XCTNSPredicateExpectation(
            predicate: NSPredicate { object, _ in
                guard let button = object as? XCUIElement else { return false }
                return !button.exists
            }, object: app.buttons["Try again"].firstMatch)
        XCTAssertEqual(XCTWaiter.wait(for: [sent], timeout: 30), .completed)
        app.swipeDown(velocity: .slow)
        XCTAssertTrue(app.staticTexts["4 need attention"].waitForExistence(timeout: 30))
        XCTAssertFalse(app.buttons["Review visit photo"].firstMatch.exists)
    }

    private func reviewMatch() {
        app.launch()
        ready("4 need attention").tap()
        scrollTo("Review latest job").tap()
        scrollTo("Review matching unit").tap()
        let oldSite = app.staticTexts["310 Market Street"].firstMatch
        let newSite = app.staticTexts["312 Market Street"].firstMatch
        for _ in 0..<6 {
            if oldSite.waitForExistence(timeout: 2) && oldSite.isHittable { break }
            app.swipeUp(velocity: .slow)
        }
        XCTAssertTrue(oldSite.exists)
        XCTAssertTrue(newSite.waitForExistence(timeout: 10))
        capture("76-unit-match")
        let use = scrollTo("Use existing unit")
        let part = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "BR-10")).firstMatch
        XCTAssertTrue(part.waitForExistence(timeout: 10))
        capture("77-held-repair")
        for button in ["Go back", "Use existing unit"] {
            use.tap()
            let alert = app.alerts["Use existing unit?"]
            XCTAssertTrue(alert.waitForExistence(timeout: 10))
            let match = NSPredicate(
                format: "label CONTAINS %@ AND label CONTAINS %@ AND label CONTAINS %@",
                "The site and model differ from your entry.", "312 Market Street", "T-7021")
            XCTAssertTrue(alert.staticTexts.matching(match).firstMatch.exists)
            if button == "Go back" { capture("79-confirm-equipment") }
            alert.buttons[button].tap()
            let dismissed = XCTNSPredicateExpectation(
                predicate: NSPredicate(format: "exists == false"), object: alert)
            XCTAssertEqual(XCTWaiter.wait(for: [dismissed], timeout: 10), .completed)
        }
        scrollTo("Resume repair draft").tap()
        let action = app.descendants(matching: .any).matching(identifier: "action").firstMatch
        for _ in 0..<5 {
            if action.waitForExistence(timeout: 2) && action.isHittable { break }
            app.swipeUp(velocity: .slow)
        }
        XCTAssertEqual(action.value as? String, "Replaced bracket")
        capture("78-recovered-repair")
        app.terminate()
    }

    private func checkUpdate() throws {
        let host = URL(string: "http://127.0.0.1:8787/__field/")!
        for step in ["retire", "disconnect"] {
            _ = try Data(contentsOf: host.appendingPathComponent(step))
            app.launch()
            _ = ready("Check access again")
            XCTAssertTrue(app.staticTexts["Update DuctDelta"].exists)
            XCTAssertTrue(app.staticTexts["1 change waiting to sync · 3 saved drafts"].exists)
            XCTAssertTrue(
                app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH %@", "Latest recorded save"))
                    .firstMatch.exists)
            XCTAssertTrue(app.staticTexts["Ask your company administrator for the latest version."].exists)
            XCTAssertFalse(app.buttons["Open App Store"].exists)
            XCTAssertFalse(app.buttons["1 needs attention"].exists)
            XCTAssertFalse(queueText(note).exists)
            if step == "retire" {
                capture("81-update")
                app.terminate()
            }
        }
        _ = try Data(contentsOf: host.appendingPathComponent("reconnect"))
        _ = try Data(contentsOf: host.appendingPathComponent("support"))
        ready("Check access again").tap()
        ready("1 needs attention").tap()
        checkQueue()
        app.terminate()
    }

    func testConfirmedMoveSurvivesRestart() throws {
        try XCTSkipUnless(
            ProcessInfo.processInfo.environment["DUCTDELTA_UPGRADE"] == "1",
            "Run checks/ios.sh to seed the synthetic earlier database")
        continueAfterFailure = false
        review()
        capture("18-upgrade")
        choose("Go back")
        _ = ready("Move and sync")
        app.terminate()

        // Cancelling must leave the original offer intact across a restart.
        review()
        choose("Move and sync")
        checkQueue("5 need attention")
        capture("19-recovered")
        reviewPhoto()
        app.terminate()
        reviewMatch()

        // Hold the account check at a real network boundary. A saved login
        // must not reveal jobs or flash the email form during the wait.
        let host = URL(string: "http://127.0.0.1:8787/__field/")!
        _ = try Data(contentsOf: host.appendingPathComponent("hold-account"))
        app.launch()
        XCTAssertTrue(app.staticTexts["Checking access and saved work…"].waitForExistence(timeout: 12))
        XCTAssertFalse(app.buttons["Send code"].exists)
        XCTAssertFalse(app.staticTexts["Your day"].exists)
        XCTAssertFalse(app.buttons["1 needs attention"].exists)
        capture("82-starting")
        _ = try Data(contentsOf: host.appendingPathComponent("resume-account"))
        XCTAssertTrue(app.staticTexts["Your day"].waitForExistence(timeout: 30))
        XCTAssertFalse(app.buttons["Review earlier work"].exists)
        ready("1 needs attention").tap()
        checkQueue()
        ready("Saved drafts").tap()
        let draft = ready("New job", value: "No site selected")
        XCTAssertFalse(
            app.buttons.matching(NSPredicate(format: "value == %@", "Private unrelated note")).firstMatch.exists)
        // The earlier conflict left an edit on this phone. The import
        // and equipment review must preserve it alongside the two other drafts.
        XCTAssertTrue(app.buttons["Edit report"].firstMatch.exists)
        XCTAssertTrue(app.buttons["Repair report"].firstMatch.exists)
        capture("20-drafts")
        draft.tap()
        let issue = app.descendants(matching: .any).matching(identifier: "fault").firstMatch
        XCTAssertTrue(issue.waitForExistence(timeout: 30))
        XCTAssertEqual(issue.value as? String, note)
        app.terminate()
        try checkUpdate()
    }
}
#endif
