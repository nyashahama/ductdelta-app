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
        XCTAssertTrue(app.staticTexts["1 change · 1 draft · 0 attachments"].waitForExistence(timeout: 30))
        XCTAssertFalse(queueText(note).exists)
        XCTAssertFalse(queueText("Private unrelated note").exists)
    }

    private func choose(_ label: String) {
        ready("Move and sync").tap()
        let alert = app.alerts["Move and sync?"]
        XCTAssertTrue(alert.waitForExistence(timeout: 30))
        alert.buttons[label].tap()
    }

    private func checkQueue() {
        XCTAssertTrue(app.staticTexts["1 needs attention"].waitForExistence(timeout: 30))
        XCTAssertTrue(queueText(note).waitForExistence(timeout: 30))
        XCTAssertTrue(app.staticTexts["This record changed. Review the latest version before trying again."].exists)
        XCTAssertFalse(queueText("Private unrelated note").exists)
        XCTAssertFalse(app.buttons["Move and sync"].exists)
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
        checkQueue()
        capture("19-recovered")
        app.terminate()

        // Restore the Keychain login and protected work without re-entering a code.
        app.launch()
        XCTAssertTrue(app.staticTexts["Your day"].waitForExistence(timeout: 30))
        XCTAssertFalse(app.buttons["Review earlier work"].exists)
        ready("1 needs attention").tap()
        checkQueue()
        ready("Saved drafts").tap()
        let draft = ready("New job", value: "No site selected")
        XCTAssertFalse(
            app.buttons.matching(NSPredicate(format: "value == %@", "Private unrelated note")).firstMatch.exists)
        capture("20-drafts")
        draft.tap()
        let issue = app.descendants(matching: .any).matching(identifier: "fault").firstMatch
        XCTAssertTrue(issue.waitForExistence(timeout: 30))
        XCTAssertEqual(issue.value as? String, note)
        app.terminate()
    }
}
#endif
