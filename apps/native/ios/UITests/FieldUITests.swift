import UIKit
import XCTest

final class FieldUITests: XCTestCase {
    let app = XCUIApplication()
    // A 48-point view at a fractional origin measured 47.99999999999997
    // on a 3x display. Allow floating-point noise, well below one pixel.
    private let minimumTouchExtent: CGFloat = 48 - 0.000_001
    private let currentJobButton = "job-0199d809-a273-7d9d-84f7-110e64672001"
    private let previousVisitButton = "match-0199d809-a273-7d9d-84f7-110e64672004"
    private let bakeryMatchButton = "match-0199d809-a273-7d9d-84f7-110e64672010"

    // Some controls wait for the next scheduled poll. Keep XCTest responsive
    // while the app talks to the server and read a fresh response every time.
    private func fixture(
        _ path: String, _ expected: [String: Bool], file: StaticString = #filePath, line: UInt = #line
    ) async throws {
        let url = URL(string: "http://127.0.0.1:8787" + path)!
        let request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData)
        let (data, response) = try await URLSession.shared.data(for: request)
        let status = (response as? HTTPURLResponse)?.statusCode
        XCTAssertEqual(status, 200, path, file: file, line: line)
        let actual = try JSONDecoder().decode([String: Bool].self, from: data)
        XCTAssertEqual(actual, expected, path, file: file, line: line)
    }

    private func capture(_ name: String) {
        let shot = XCUIScreen.main.screenshot()
        let image = XCTAttachment(data: shot.pngRepresentation, uniformTypeIdentifier: "public.png")
        image.name = name
        image.lifetime = .keepAlways
        add(image)
        print("DuctDelta captured", name)
        if ["03-job", "23-zoom", "24-evidence"].contains(name) {
            checkPhotoStatusBar(shot, overPhoto: name != "03-job", screen: name)
        }
    }

    override func tearDown() {
        if (testRun?.failureCount ?? 0) > 0 {
            capture("failed")
            print("Final screen", app.debugDescription)
        }
        super.tearDown()
    }

    private func checkRestoredNote() {
        // Only the last line extends into the middle of the field.
        let note = "1\n2\n3\n4\n5\n6\n7\n8\nZone 4"
        let field = app.descendants(matching: .any).matching(identifier: "visit-note-input").firstMatch
        let hide = app.buttons["Hide keyboard"].firstMatch
        let close = app.buttons["Close note"].firstMatch
        let save = app.buttons["visit-note-save"].firstMatch
        func keepDraft() {
            tap("Close note")
            let gone = XCTNSPredicateExpectation(predicate: NSPredicate(format: "exists == false"), object: close)
            XCTAssertEqual(XCTWaiter.wait(for: [gone], timeout: 10), .completed)
        }
        func checkLine(_ name: String) {
            XCTAssertTrue(hide.waitForExistence(timeout: 15))
            expectText(field, note)
            // A tap to focus would move the caret and mask a stale scroll offset.
            XCTAssertTrue(save.isHittable)
            XCTAssertLessThanOrEqual(field.frame.maxY, save.frame.minY)
            capture(name)
            checkLastNoteLine(field)
        }

        tap("Continue visit")
        tap("Note")
        XCTAssertTrue(hide.waitForExistence(timeout: 15))
        app.typeText(note)
        expectText(field, note)
        keepDraft()

        let previous = app.launchArguments
        app.terminate()
        let category = UIContentSizeCategory.accessibilityExtraExtraExtraLarge
        app.launchArguments = ["-UIPreferredContentSizeCategoryName", category.rawValue]
        app.launch()
        tap("Continue visit")
        // The direct path presents a new sheet. More actions reuses one.
        tap("Note")
        checkLine("128-note-direct")
        keepDraft()
        tap("More actions")
        tap("Add note")
        checkLine("128-note-resumed")
        app.typeText("2")
        expectText(field, note + "2")
        app.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: note.count + 1))
        let cleared = XCTNSPredicateExpectation(
            predicate: NSPredicate { _, _ in
                field.exists && (field.value as? String ?? "").isEmpty && save.exists && !save.isEnabled
            }, object: field)
        XCTAssertEqual(
            XCTWaiter.wait(for: [cleared], timeout: 15), .completed, "Clearing the note must disable Save")
        keepDraft()
        app.terminate()
        app.launchArguments = previous
        app.launch()
        XCTAssertTrue(app.staticTexts["Your day"].waitForExistence(timeout: 30))
    }

    // A LazyVStack only publishes nearby rows to the accessibility tree.
    // Start from the visible screen and reveal them like a technician would.
    private func reveal(_ label: String) -> XCUIElement {
        reveal(app.buttons[label].firstMatch)
    }

    private func reveal(_ element: XCUIElement) -> XCUIElement {
        if !element.waitForExistence(timeout: 3) {
            for _ in 0..<6 {
                app.swipeUp(velocity: .slow)
                if element.waitForExistence(timeout: 1) { break }
            }
        }
        return element
    }

    private func tap(_ label: String) {
        let lazyRow =
            label.hasPrefix("View issue photo") || label.hasPrefix("reference-")
            || [
                "Choose a site", "Change site", "Sign out", "Start over", "Saved drafts", "Signed-in devices",
                "Edit report", "Save edits", "Record repair", "Earlier repair draft", "Use earlier draft",
                "Start diagnosis", "View latest report", "View nameplate", "View report", "Visit log",
            ].contains(label)
        let button = lazyRow ? reveal(label) : app.buttons[label].firstMatch
        ready(button, label)
        button.tap()
    }

    private func checkLargestDay() {
        let previous = app.launchArguments
        let size = UIContentSizeCategory.accessibilityExtraExtraExtraLarge
        app.terminate()
        app.launchArguments = ["-UIPreferredContentSizeCategoryName", size.rawValue]
        app.launch()

        let title = app.staticTexts["Your day"].firstMatch
        let visit = app.buttons["Continue visit"].firstMatch
        let active = app.buttons[currentJobButton].firstMatch
        XCTAssertTrue(title.waitForExistence(timeout: 30))
        XCTAssertTrue(visit.waitForExistence(timeout: 30))
        XCTAssertTrue(active.waitForExistence(timeout: 10))
        capture("127-largest-day")

        // Inspect the original viewport. Scrolling to a button hides overlap
        // with the pinned action and lets a broken layout pass.
        let screen = app.frame
        let font = UIFontMetrics(forTextStyle: .title2)
        let traits = UITraitCollection(preferredContentSizeCategory: size)
        XCTAssertLessThan(title.frame.height, font.scaledValue(for: 30, compatibleWith: traits) * 1.6)
        var seen = ["Your day": title.frame]
        for label in ["History", "Find a job", "Refresh", "Choose job", "Open profile", "Continue visit"] {
            let button = app.buttons[label].firstMatch
            XCTAssertTrue(button.isHittable, label)
            let frame = button.frame
            XCTAssertTrue(screen.contains(frame), label)
            XCTAssertGreaterThanOrEqual(min(frame.width, frame.height), minimumTouchExtent, label)
            for (name, other) in seen {
                let overlap = frame.intersection(other)
                XCTAssertTrue(
                    overlap.isEmpty || min(overlap.width, overlap.height) < 0.5, label + " overlaps " + name)
            }
            seen[label] = frame
        }
        XCTAssertTrue(active.isHittable)
        XCTAssertGreaterThanOrEqual(visit.frame.minY - active.frame.minY, minimumTouchExtent)

        app.terminate()
        app.launchArguments = previous
        app.launch()
        XCTAssertTrue(visit.waitForExistence(timeout: 30))
    }

    private func touchTarget(_ label: String) -> XCUIElement {
        let button = app.buttons[label].firstMatch
        ready(button, label)
        let frame = button.frame
        XCTAssertGreaterThanOrEqual(frame.height, minimumTouchExtent, label)
        XCTAssertGreaterThanOrEqual(frame.width, minimumTouchExtent, label)
        return button
    }

    private func ready(_ element: XCUIElement, _ label: String) {
        XCTAssertTrue(element.waitForExistence(timeout: 30), "Missing " + label)
        for _ in 0..<6 {
            if element.isHittable { break }
            if element.frame.midY < app.frame.midY {
                app.swipeDown(velocity: .slow)
            } else {
                app.swipeUp(velocity: .slow)
            }
        }
        if element.isHittable && element.isEnabled { return }
        let usable = XCTNSPredicateExpectation(
            predicate: NSPredicate { object, _ in
                guard let element = object as? XCUIElement else { return false }
                return element.exists && element.isEnabled && element.isHittable
            }, object: element)
        XCTAssertEqual(XCTWaiter.wait(for: [usable], timeout: 30), .completed, "Unavailable " + label)
    }

    // typeText can return while accessibility still exposes a prefix of the
    // input. Wait for the exact value before the next edit or dismissal.
    private func expectText(
        _ input: XCUIElement, _ expected: String, file: StaticString = #filePath, line: UInt = #line
    ) {
        let complete = XCTNSPredicateExpectation(
            predicate: NSPredicate { object, _ in
                guard let field = object as? XCUIElement else { return false }
                return (field.value as? String) == expected
            }, object: input)
        XCTAssertEqual(
            XCTWaiter.wait(for: [complete], timeout: 30), .completed,
            "Expected \(expected), found \(input.value as? String ?? "no text")", file: file, line: line)
    }

    // Older simulators can ignore a tap while the app finishes launching.
    // This control is present for a focused field even with a hardware keyboard.
    private var keyboardDone: XCUIElement { app.buttons["dismiss-keyboard"].firstMatch }

    private func focus(_ input: XCUIElement, _ label: String, at end: Bool = false) {
        ready(input, label)
        for _ in 0..<2 {
            if end { input.coordinate(withNormalizedOffset: .init(dx: 0.95, dy: 0.75)).tap() } else { input.tap() }
            if keyboardDone.waitForExistence(timeout: 5) { return }
        }
        XCTFail("Could not focus " + label)
    }

    private func type(_ field: String, _ text: String) {
        let input = app.descendants(matching: .any).matching(identifier: field).firstMatch
        focus(input, field)
        input.typeText(text)
        tap("dismiss-keyboard")
    }

    private func checkReportedIssue(_ symptom: XCUIElement) {
        let reported = "Freezer temperature rising"
        let use = "Use reported issue"
        let entry = app.buttons[use].firstMatch
        ready(symptom, "Confirm the symptom")
        XCTAssertEqual(symptom.value as? String, reported)
        XCTAssertFalse(entry.exists)
        focus(symptom, "Confirm the symptom", at: true)
        symptom.typeText(" fast")
        tap("dismiss-keyboard")
        let edited = symptom.value as? String
        XCTAssertTrue(edited?.lowercased().contains("fast") == true)
        tap(use)
        let prompt = app.alerts[use + "?"]
        XCTAssertTrue(prompt.waitForExistence(timeout: 15))
        XCTAssertTrue(
            prompt.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", reported)).firstMatch.exists)
        capture("85-restore-symptom")
        prompt.buttons["Go back"].tap()
        ready(symptom, "Confirm the symptom")
        XCTAssertEqual(symptom.value as? String, edited)
        tap(use)
        XCTAssertTrue(prompt.waitForExistence(timeout: 15))
        prompt.buttons[use].tap()
        ready(symptom, "Confirm the symptom")
        XCTAssertEqual(symptom.value as? String, reported)
        XCTAssertFalse(entry.exists)
    }

    private func checkMicrophoneDenial(_ symptom: XCUIElement) {
        let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        let prompt = springboard.alerts.firstMatch
        // A slow scroll can finish over another control. Neither lifting
        // nor pausing there should count as a tap or ask for access.
        let record = touchTarget("Record symptom")
        let start = record.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
        let end = start.withOffset(CGVector(dx: 0, dy: 100))
        XCTAssertTrue(app.frame.insetBy(dx: 10, dy: 30).contains(end.screenPoint))
        start.press(forDuration: 0.05, thenDragTo: end, withVelocity: .slow, thenHoldForDuration: 0.35)
        XCTAssertFalse(prompt.waitForExistence(timeout: 2), "Scrolling requested microphone access")
        XCTAssertTrue(record.exists)

        // Go through the system prompt on a fresh simulator and only tap the denial.
        tap("Record symptom")
        XCTAssertTrue(prompt.waitForExistence(timeout: 20))
        let message = ([prompt.label] + prompt.staticTexts.allElementsBoundByIndex.map(\.label))
            .joined(separator: " ").lowercased()
        XCTAssertTrue(message.contains("ductdelta") && message.contains("microphone"))
        let deny = prompt.buttons.matching(
            NSPredicate(format: "label BEGINSWITH[c] 'Don' AND label ENDSWITH[c] 'Allow'")
        ).firstMatch
        XCTAssertTrue(deny.waitForExistence(timeout: 10))
        deny.tap()
        let warning = app.staticTexts["Microphone access is off. You can type instead."].firstMatch
        XCTAssertTrue(warning.waitForExistence(timeout: 15))
        // ready() scrolls. Both choices must be usable without that help.
        for label in ["Open Settings", "Continue without voice"] {
            let button = app.buttons[label].firstMatch
            XCTAssertTrue(button.waitForExistence(timeout: 10), label)
            XCTAssertTrue(button.isHittable && button.isEnabled, label)
            XCTAssertTrue(app.frame.contains(button.frame), label)
            XCTAssertGreaterThanOrEqual(button.frame.height, minimumTouchExtent, label)
        }
        capture("84-voice-denied")
        tap("Continue without voice")
        // With permission already denied, the warning replaces the button
        // mid-hold, just as review replaces it at the recording limit.
        // The next tap must still work after the original finger lifts.
        XCTAssertTrue(warning.waitForNonExistence(timeout: 10))
        touchTarget("Record symptom").press(forDuration: 1.5)
        XCTAssertTrue(warning.waitForExistence(timeout: 10))
        tap("Continue without voice")
        XCTAssertTrue(warning.waitForNonExistence(timeout: 10))
        tap("Record symptom")
        XCTAssertTrue(warning.waitForExistence(timeout: 10))
        tap("Continue without voice")
        XCTAssertTrue(app.buttons["Record symptom"].firstMatch.waitForExistence(timeout: 10))
        XCTAssertEqual(symptom.value as? String, "Freezer temperature rising")
    }

    // Return can change the keyboard frame while the input stays focused.
    // Check the complete controls in the settled viewport without scrolling,
    // tapping the field again or hiding the keyboard to rescue the layout.
    private func checkReportCorrection(_ title: String, _ input: XCUIElement, _ message: XCUIElement) {
        let label = app.staticTexts[title].firstMatch
        let body = app.scrollViews.firstMatch
        let submit = app.buttons["Confirm and close"].firstMatch
        let hide = keyboardDone
        let keyboard = app.keyboards.firstMatch
        let window = app.frame
        let stableAfter = ProcessInfo.processInfo.systemUptime + 0.4
        let visible = XCTNSPredicateExpectation(
            predicate: NSPredicate { _, _ in
                guard ProcessInfo.processInfo.systemUptime >= stableAfter,
                    [label, input, message, submit, hide].allSatisfy({ $0.exists && $0.isHittable })
                else { return false }
                // A simulator with a hardware keyboard may have no software keyboard.
                let panel = keyboard.exists ? window.intersection(keyboard.frame) : .null
                let bottom = panel.isEmpty ? window.maxY : panel.minY
                let heading = label.frame
                let field = input.frame
                let warning = message.frame
                // Each frame read queries the simulator. Use one measurement
                // per control for every comparison in this sample.
                let viewport = body.frame
                let action = submit.frame
                let dismiss = hide.frame
                // Allow for rounding of accessible frames, but keep the
                // message off the divider whenever the group has room.
                let clearance: CGFloat = viewport.height - (warning.maxY - heading.minY) >= 16 ? 6 : 0
                return heading.minY >= viewport.minY && heading.maxY <= field.minY
                    && field.maxY <= warning.minY && warning.maxY + clearance <= viewport.maxY
                    && warning.maxY < action.minY
                    && max(action.maxY, dismiss.maxY) <= bottom + 0.5
                    && abs(action.midY - dismiss.midY) <= 2
            }, object: input)
        XCTAssertEqual(XCTWaiter.wait(for: [visible], timeout: 30), .completed, "Obscured correction for " + title)
    }

    private func checkFocusedEditor(_ input: XCUIElement, _ title: String) {
        let label = app.staticTexts[title].firstMatch
        let body = app.scrollViews.firstMatch
        let settled = ProcessInfo.processInfo.systemUptime + 0.4
        let visible = XCTNSPredicateExpectation(
            predicate: NSPredicate { _, _ in
                guard ProcessInfo.processInfo.systemUptime >= settled, label.isHittable, input.isHittable else {
                    return false
                }
                let viewport = body.frame
                let heading = label.frame
                let entry = input.frame
                // The field's accessibility frame excludes its padding.
                // The keyboard frame can exclude the suggestions and Done.
                let bottom = entry.maxY + 14
                let clearance: CGFloat = viewport.height - (bottom - heading.minY) >= 16 ? 6 : 0
                return heading.minY >= viewport.minY - 0.5 && heading.maxY <= entry.minY
                    && bottom + clearance <= viewport.maxY + 0.5
            }, object: input)
        XCTAssertEqual(XCTWaiter.wait(for: [visible], timeout: 30), .completed, "Obscured editor for " + title)
    }

    private func checkFaultCodes() {
        let disclosure = reveal("Fault codes")
        ready(disclosure, "Fault codes")
        disclosure.tap()
        let input = reveal(app.descendants(matching: .any).matching(identifier: "pendingCode").firstMatch)
        focus(input, "Code on display")
        let code = String(repeating: "w", count: 40)
        let warning = app.staticTexts["Use up to 40 characters per uppercase code."].firstMatch
        input.typeText(code + "e")
        XCTAssertTrue(warning.waitForExistence(timeout: 10))
        checkReportCorrection("Code on display", input, warning)
        input.typeText("\n")
        checkReportCorrection("Code on display", input, warning)
        XCTAssertTrue(warning.exists)
        expectText(input, code + "e")
        capture("74-code-limit")
        input.typeText(XCUIKeyboardKey.delete.rawValue)
        expectText(input, code)
        XCTAssertFalse(warning.exists)
        input.typeText("\n")
        let remove = app.buttons["Remove code 1"].firstMatch
        XCTAssertTrue(remove.waitForExistence(timeout: 10))
        if keyboardDone.exists { tap("dismiss-keyboard") }
        ready(remove, "Remove code 1")
        XCTAssertTrue(app.staticTexts[code.uppercased()].exists)
        capture("75-code-added")
        remove.tap()
        XCTAssertTrue(input.waitForExistence(timeout: 10))
        XCTAssertFalse(remove.exists)
    }

    private func checkStepOptions() {
        // Browsing both sets of reasons must leave the visit unchanged.
        let concern = reveal("Skip or report a concern")
        ready(concern, "Skip or report a concern")
        concern.tap()
        XCTAssertTrue(reveal(app.staticTexts["Why can’t you do this check?"].firstMatch).exists)
        XCTAssertTrue(reveal("Can’t reach it").exists)
        let skip = reveal("Skip this check")
        let feedback = reveal("Report a concern")
        ready(feedback, "Report a concern")
        XCTAssertTrue(skip.isSelected)
        XCTAssertFalse(feedback.isSelected)
        XCTAssertEqual(skip.frame.width, feedback.frame.width, accuracy: 1)
        XCTAssertGreaterThanOrEqual(feedback.frame.height, minimumTouchExtent)
        feedback.tap()
        XCTAssertTrue(reveal(app.staticTexts["What’s wrong with the guidance?"].firstMatch).exists)
        XCTAssertTrue(feedback.isSelected)
        let unsafe = reveal("Unsafe suggestion")
        ready(unsafe, "Feedback reasons")
        XCTAssertFalse(app.buttons["Can’t reach it"].exists)
        capture("99-step-options")
        // Keep this as a draft. Ending the diagnosis must say what happens to it.
        unsafe.tap()
        let safetyWarning = app.staticTexts.matching(
            NSPredicate(format: "label CONTAINS %@", "No lead is notified.")
        ).firstMatch
        ready(reveal(safetyWarning), "Safety stop warning")
        ready(reveal("Stop and report safety concern"), "Safety report action")
    }

    private func endDiagnosis() {
        tap("Continue diagnosis")
        XCTAssertTrue(app.staticTexts["Is the freezer display lit?"].waitForExistence(timeout: 30))
        let lead = reveal("Contacted a lead")
        ready(lead, "Contacted a lead")
        lead.tap()
        let note = reveal(app.descendants(matching: .any).matching(identifier: "endNote").firstMatch)
        type("endNote", "Called Sam")
        let title = "End and discard drafts"
        let end = reveal(title)
        ready(end, title)
        end.tap()
        let prompt = app.alerts[title + "?"]
        XCTAssertTrue(prompt.waitForExistence(timeout: 15))
        XCTAssertTrue(
            prompt.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "repair report")).firstMatch.exists
        )
        XCTAssertTrue(
            prompt.staticTexts.matching(
                NSPredicate(format: "label CONTAINS %@", "Your safety concern won’t be sent.")
            ).firstMatch.exists)
        capture("67-end-warning")
        prompt.buttons["Go back"].tap()
        ready(end, title)
        XCTAssertEqual(note.value as? String, "Called Sam")
        end.tap()
        XCTAssertTrue(prompt.waitForExistence(timeout: 15))
        prompt.buttons[title].tap()
        XCTAssertTrue(app.staticTexts["Work order"].firstMatch.waitForExistence(timeout: 30))
        let log = reveal("View visit log")
        ready(log, "View visit log")
        XCTAssertTrue((log.value as? String)?.contains("Contacted a lead · 1 step") == true)
        capture("68-ended-job")
        log.tap()
        XCTAssertTrue(app.staticTexts["DIAGNOSIS ENDED · READ ONLY"].firstMatch.waitForExistence(timeout: 15))
        let serial = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "A1850")).firstMatch
        XCTAssertTrue(serial.waitForExistence(timeout: 30))
        let message = reveal(app.staticTexts["Called Sam"].firstMatch)
        ready(message, "Called Sam")
        XCTAssertFalse(app.buttons["More actions"].exists)
        XCTAssertFalse(app.buttons["Correct"].exists)
        capture("69-ended-log")
        tap("Back")
        XCTAssertTrue(reveal("Start diagnosis").waitForExistence(timeout: 30))
    }

    private func checkSavedDetail(_ title: String, banner: String, image: String) throws {
        let status = app.buttons[banner].firstMatch
        let value = NSPredicate { element, _ in
            guard let button = element as? XCUIElement, button.exists, button.isEnabled,
                let stamp = button.value as? String
            else { return false }
            return stamp.hasPrefix(title + " · ")
                && stamp.range(of: #"\d{2}:\d{2}"#, options: .regularExpression) != nil
        }
        let ready = XCTNSPredicateExpectation(predicate: value, object: status)
        XCTAssertEqual(
            XCTWaiter.wait(for: [ready], timeout: 15), .completed,
            title + " expected, found " + (status.value as? String ?? "no saved time"))
        // Keep the geometry, audit and real tap in the same run even if the
        // simulator reports a failed hit test. Every finding still fails this test.
        let previous = continueAfterFailure
        continueAfterFailure = true
        defer { continueAfterFailure = previous }
        let hittable = XCTNSPredicateExpectation(
            predicate: NSPredicate { element, _ in
                guard let button = element as? XCUIElement else { return false }
                return button.exists && button.isHittable
            }, object: status)
        XCTAssertEqual(XCTWaiter.wait(for: [hittable], timeout: 5), .completed, "Open Sync from " + title)
        let frame = status.frame
        XCTAssertGreaterThanOrEqual(frame.height, minimumTouchExtent, title)
        XCTAssertEqual(frame.width, app.frame.width, accuracy: 1)
        capture(image)
        try app.performAccessibilityAudit(for: [.hitRegion, .sufficientElementDescription, .textClipped]) { issue in
            print("Accessibility issue", title, issue.compactDescription, issue.element?.debugDescription ?? "")
            return false
        }
    }

    @MainActor
    private func checkRestoredDay() async throws {
        app.terminate()
        try await fixture("/__field/hold-day", ["ready": false, "opened": false])
        app.launch()
        XCTAssertTrue(app.staticTexts["CHECKING SAVED JOBS"].firstMatch.waitForExistence(timeout: 30))
        XCTAssertTrue(app.buttons[currentJobButton].firstMatch.waitForExistence(timeout: 10))
        capture("86-checking-jobs")
        try await fixture("/__field/hold-job", ["ready": false, "requested": false])
        tap(currentJobButton)
        XCTAssertTrue(app.staticTexts["Checking for updates…"].firstMatch.waitForExistence(timeout: 10))
        XCTAssertTrue(app.staticTexts["No cooling in the west lobby"].firstMatch.waitForExistence(timeout: 5))
        XCTAssertTrue(app.staticTexts["Civic Center"].firstMatch.exists)
        XCTAssertFalse(app.buttons["Continue diagnosis"].firstMatch.exists)
        capture("89-saved-preview")
        try await fixture("/__field/resume-day", ["ready": true, "opened": true])
        try await fixture("/__field/resume-job", ["ready": true, "requested": true])
        XCTAssertTrue(app.buttons["Continue diagnosis"].firstMatch.waitForExistence(timeout: 15))
        XCTAssertFalse(app.staticTexts["Checking for updates…"].firstMatch.exists)
        XCTAssertTrue(app.buttons["Open in Maps"].firstMatch.waitForExistence(timeout: 10))
        tap("Back")
        XCTAssertTrue(app.staticTexts["Your day"].waitForExistence(timeout: 15))
        checkLargestDay()
    }

    private func checkEnlargedPhoto() {
        let original = app.launchArguments
        defer { app.launchArguments = original }
        app.terminate()
        app.launchArguments = [
            "-UIPreferredContentSizeCategoryName", UIContentSizeCategory.accessibilityExtraExtraExtraLarge.rawValue,
        ]
        app.launch()
        tap("Continue visit")
        // At AX5, swipes in the answer editor can leave the log offscreen.
        // Use the toolbar shortcut. The standard-size tour opens the same
        // evidence from the diagnosis itself.
        let log = touchTarget("Visit log")
        capture("125-enlarged-visit")
        for button in [log, touchTarget("Note"), touchTarget("More actions")] {
            checkVisitSymbol(button)
        }
        log.tap()
        XCTAssertTrue(app.staticTexts["Visit log"].firstMatch.waitForExistence(timeout: 30))
        tap("View issue photo 1 of 2")
        XCTAssertTrue(app.buttons["Zoom in"].firstMatch.waitForExistence(timeout: 30))
        tap("Next photo")
        let position = app.staticTexts["Issue photo 2 of 2"].firstMatch
        XCTAssertTrue(position.waitForExistence(timeout: 30))
        XCTAssertTrue(app.buttons["Zoom in"].firstMatch.waitForExistence(timeout: 30))
        capture("124-enlarged-photo")
        let screen = app.frame
        // At AX5 a split "Done" still has a large, hittable frame. Reserve
        // one row for the commands and up to two lines for the position.
        XCTAssertLessThanOrEqual(position.frame.height, 104)
        XCTAssertEqual(position.frame.midX, screen.midX, accuracy: 1)
        let previous = app.buttons["Previous photo"].firstMatch
        let next = app.buttons["Next photo"].firstMatch
        XCTAssertGreaterThanOrEqual(position.frame.minX, previous.frame.maxX)
        XCTAssertLessThanOrEqual(position.frame.maxX, next.frame.minX)
        checkPhotoArrow(previous, enabled: true)
        checkPhotoArrow(next, enabled: false)
        var edge = screen.minX
        for label in ["Reset", "Zoom out", "Zoom in", "Done"] {
            let button = app.buttons[label].firstMatch
            let enabled = label == "Zoom in" || label == "Done"
            XCTAssertEqual(button.isEnabled, enabled, label)
            if enabled { XCTAssertTrue(button.isHittable, label) }
            let frame = button.frame
            XCTAssertTrue(screen.contains(frame), label)
            XCTAssertGreaterThanOrEqual(min(frame.width, frame.height), minimumTouchExtent, label)
            XCTAssertLessThanOrEqual(frame.height, 64, label)
            XCTAssertGreaterThanOrEqual(frame.minX, edge - 0.000_001, label)
            edge = frame.maxX
        }
        for _ in 0..<5 { tap("Zoom in") }
        XCTAssertFalse(app.buttons["Zoom in"].firstMatch.isEnabled)
        tap("Zoom out")
        XCTAssertTrue(app.buttons["Zoom in"].firstMatch.isEnabled)
        tap("Reset")
        XCTAssertFalse(app.buttons["Zoom out"].firstMatch.isEnabled)
        XCTAssertFalse(app.buttons["Reset"].firstMatch.isEnabled)
        tap("Done")
        tap("Back")
        checkPhotoSources()
    }

    private func checkPhotoSources() {
        // The white margin scrolls the visit even beside the text editor.
        let header = touchTarget("Visit log").frame
        let camera = app.buttons["Take photo"].firstMatch
        let album = app.buttons["Choose photo"].firstMatch
        let start = app.coordinate(withNormalizedOffset: CGVector(dx: 0.03, dy: 0.76))
        let end = app.coordinate(withNormalizedOffset: CGVector(dx: 0.03, dy: 0.39))
        for _ in 0..<18 {
            if camera.exists, album.exists, camera.isHittable, album.isHittable,
                camera.frame.minY >= header.maxY, album.frame.maxY <= app.frame.maxY
            {
                break
            }
            start.press(forDuration: 0.1, thenDragTo: end, withVelocity: .fast, thenHoldForDuration: 0.2)
        }
        let first = touchTarget("Take photo").frame
        let second = touchTarget("Choose photo").frame
        capture("126-photo-sources")
        XCTAssertGreaterThanOrEqual(first.minY, header.maxY)
        XCTAssertGreaterThanOrEqual(second.minY, first.maxY + 7)
        XCTAssertLessThanOrEqual(second.maxY, app.frame.maxY)
        XCTAssertEqual(first.minX, second.minX, accuracy: 1)
        XCTAssertEqual(first.maxX, second.maxX, accuracy: 1)
        XCTAssertGreaterThanOrEqual(first.width, app.frame.width - 80)
    }

    private func findJob() {
        // Use the padding, outside the magnifying glass. One tap must open search.
        let search = touchTarget("Find a job")
        search.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.88)).tap()
        let field = app.textFields["q"].firstMatch
        XCTAssertTrue(field.waitForExistence(timeout: 30), "Search did not open from Day")
        XCTAssertTrue(keyboardDone.waitForExistence(timeout: 10))
        field.typeText("A1850")
        let match = app.buttons[bakeryMatchButton].firstMatch
        XCTAssertTrue(match.waitForExistence(timeout: 30))
        XCTAssertTrue(match.label.contains("Opened 1 Jul 2026, 07:00"))
        XCTAssertTrue(match.label.contains("Serial number A1850"))
        XCTAssertTrue(keyboardDone.exists)
        let count = app.staticTexts["1 match"].firstMatch
        XCTAssertTrue(count.waitForExistence(timeout: 30))
        XCTAssertEqual(match.frame.minX, count.frame.minX, accuracy: 1)
        XCTAssertLessThanOrEqual(match.frame.maxY, keyboardDone.frame.minY)
        capture("57-find-job")
        let clear = touchTarget("clear-q")
        clear.tap()
        XCTAssertTrue(
            app.staticTexts["Search by site, address, work order, issue, make, model or serial."].waitForExistence(
                timeout: 10))
        XCTAssertFalse(match.exists)
        XCTAssertFalse(clear.exists)
        XCTAssertTrue(keyboardDone.exists)
        capture("58-clear-search")

        // The padding must clear just as reliably as a tap on the symbol.
        field.typeText("A185")
        expectText(field, "A185")
        touchTarget("clear-q").coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.84)).tap()
        let cleared = XCTNSPredicateExpectation(predicate: NSPredicate(format: "exists == false"), object: clear)
        XCTAssertEqual(XCTWaiter.wait(for: [cleared], timeout: 10), .completed)
        XCTAssertTrue(keyboardDone.exists)
        field.typeText("A1850")
        expectText(field, "A1850")
        XCTAssertTrue(count.waitForExistence(timeout: 30))
        XCTAssertTrue(keyboardDone.exists)
        // Hit the card halfway through its leading padding with the keyboard up.
        let result = touchTarget(bakeryMatchButton)
        let padding = CGVector(dx: count.frame.minX + 7 - result.frame.minX, dy: result.frame.height / 2)
        result.coordinate(withNormalizedOffset: .zero).withOffset(padding).tap()
        XCTAssertTrue(app.buttons["Manage job"].firstMatch.waitForExistence(timeout: 30))
        tap("Back")
        XCTAssertTrue(match.waitForExistence(timeout: 30))
        XCTAssertEqual(field.value as? String, "A1850")
        // A separate activation from the restored list must also work.
        tap(bakeryMatchButton)
        XCTAssertTrue(app.buttons["Manage job"].firstMatch.waitForExistence(timeout: 30))
        tap("Back")
        XCTAssertTrue(match.waitForExistence(timeout: 30))
        XCTAssertEqual(field.value as? String, "A1850")
        touchTarget("Back").coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.88)).tap()
        XCTAssertTrue(app.staticTexts["Your day"].waitForExistence(timeout: 30))
    }

    @MainActor
    private func offlineMeter(keyY: CGFloat) async throws {
        try await fixture("/__field/disconnect", ["connected": false])
        tap("Back")
        tap("Enter reading")
        let banner = app.buttons["Offline · Viewing saved work"].firstMatch
        XCTAssertTrue(banner.waitForExistence(timeout: 30))
        XCTAssertTrue(app.staticTexts["54 °F"].firstMatch.waitForExistence(timeout: 10))
        // Inspect before using a helper that can scroll to a clipped button.
        let save = app.buttons["Save reading"].firstMatch
        XCTAssertTrue(save.waitForExistence(timeout: 10))
        XCTAssertTrue(save.isEnabled && save.isHittable)
        XCTAssertLessThanOrEqual(save.frame.maxY, app.frame.maxY - 4)
        XCTAssertEqual(app.buttons["4"].firstMatch.frame.midY, keyY, accuracy: 1)
        XCTAssertTrue(banner.isHittable)
        XCTAssertGreaterThanOrEqual(banner.frame.height, minimumTouchExtent)
        capture("113-offline-meter")
        banner.tap()
        let offline = app.staticTexts["Offline · Changes are saved on this phone."].firstMatch
        func checkLocalDraft(_ captureName: String) {
            XCTAssertTrue(app.staticTexts["No changes waiting"].exists)
            XCTAssertEqual(app.buttons["Saved drafts"].firstMatch.value as? String, "1 draft · Only on this phone")
            XCTAssertFalse(app.staticTexts["All changes sent"].exists)
            XCTAssertFalse(app.buttons["Sync now"].exists)
            capture(captureName)
        }
        XCTAssertTrue(offline.waitForExistence(timeout: 15))
        checkLocalDraft("116-local-reading")
        try await fixture("/__field/reconnect", ["connected": true])
        tap("Refresh")
        let connected = app.staticTexts["Connected to Brightline Mechanical"].firstMatch
        XCTAssertTrue(connected.waitForExistence(timeout: 15))
        checkLocalDraft("117-connected-draft")
        tap("Back")
        XCTAssertTrue(app.staticTexts["54 °F"].firstMatch.waitForExistence(timeout: 10))
    }

    private let pendingNoteBanner = "Offline · 1 waiting"

    private func lostNoteReceipt() throws {
        // On a busy SE simulator, resolving the field and then asking for
        // its value can keep returning a stale prefix. Find both together
        // in one accessibility snapshot, including after reopening.
        func expectNote(_ text: String, line: UInt = #line) {
            let match = NSPredicate(format: "identifier == %@ AND value == %@", "visit-note-input", text)
            let field = app.descendants(matching: .any).matching(match).firstMatch
            XCTAssertTrue(field.waitForExistence(timeout: 30), "Expected note " + text, line: line)
        }

        // Simulate a lost acknowledgement and an offline cold start.
        tap("Note")
        XCTAssertTrue(app.buttons["Close note"].waitForExistence(timeout: 15))
        let draft = app.descendants(matching: .any).matching(identifier: "visit-note-input").firstMatch
        ready(draft, "Observation")
        XCTAssertTrue(app.buttons["Hide keyboard"].waitForExistence(timeout: 10))
        draft.typeText("Vent")
        expectNote("Vent")
        tap("Close note")
        // Revisit the same draft inline, where the prompt is already gone.
        let inline = app.descendants(matching: .any).matching(identifier: "note").firstMatch
        let team = "Observation · Team note"
        focus(reveal(inline), team)
        expectText(inline, "Vent")
        XCTAssertEqual(inline.label, team)
        checkFocusedEditor(inline, team)
        let done = touchTarget("dismiss-keyboard")
        // The form margin belongs inside the hit area, right up to the edge.
        XCTAssertEqual(done.frame.maxX, app.frame.maxX, accuracy: 0.5)
        XCTAssertGreaterThanOrEqual(done.frame.width, 88 - 0.5)
        done.tap()
        tap("More actions")
        XCTAssertTrue(app.buttons["Close actions"].waitForExistence(timeout: 10))
        ready(app.buttons["Add note"].firstMatch, "Add note")
        capture("64-visit-actions")
        tap("Add note")
        let observation = app.descendants(matching: .any).matching(identifier: "visit-note-input").firstMatch
        ready(observation, "Observation")
        // On reopening a draft, check Save before scrolling or hiding
        // the keyboard. Hardware keyboards leave the whole screen free.
        let keyboard = app.keyboards.firstMatch
        let window = app.frame
        let panel = keyboard.waitForExistence(timeout: 5) ? window.intersection(keyboard.frame) : .null
        let save = app.buttons["visit-note-save"].firstMatch
        let frame = save.frame
        XCTAssertTrue(save.isHittable)
        XCTAssertGreaterThanOrEqual(frame.height, minimumTouchExtent)
        XCTAssertLessThanOrEqual(observation.frame.maxY, frame.minY + 0.5)
        XCTAssertLessThanOrEqual(frame.maxY, (panel.isEmpty ? window.maxY : panel.minY) + 0.5)
        XCTAssertTrue(app.buttons["Hide keyboard"].waitForExistence(timeout: 10))
        expectNote("Vent")
        observation.typeText(" checked")
        expectNote("Vent checked")
        tap("Hide keyboard")
        let dismissed = XCTNSPredicateExpectation(
            predicate: NSPredicate(format: "exists == false"), object: app.keyboards.firstMatch)
        XCTAssertEqual(XCTWaiter.wait(for: [dismissed], timeout: 10), .completed)
        capture("39-visit-note")
        let directSave = app.buttons["visit-note-save"]
        ready(directSave, "Save note")
        XCTAssertEqual(directSave.label, "Save note")
        directSave.tap()
        let banner = pendingNoteBanner
        XCTAssertTrue(app.buttons[banner].firstMatch.waitForExistence(timeout: 30))
        app.terminate()
        app.launch()
        XCTAssertTrue(app.buttons[banner].firstMatch.waitForExistence(timeout: 30))
        XCTAssertTrue(app.staticTexts["Your day"].waitForExistence(timeout: 30))
        XCTAssertFalse(app.buttons["Review earlier work"].firstMatch.exists)
        capture("33-offline-day")
        tap(currentJobButton)
        try checkSavedDetail("Saved job", banner: banner, image: "87-saved-job")
        let reference = app.descendants(matching: .any).matching(identifier: "work-order-reference").firstMatch
        XCTAssertTrue(reference.exists)
        XCTAssertEqual(reference.label, "WO-1042 · IN PROGRESS")
        let referenceFrame = reference.frame
        XCTAssertGreaterThanOrEqual(referenceFrame.height, 20)
        XCTAssertGreaterThanOrEqual(referenceFrame.width, app.frame.width - 48)
        tap("Continue diagnosis")
        try checkSavedDetail("Saved visit", banner: banner, image: "88-saved-visit")
        let copySymptom = touchTarget("Copy symptom")
        XCTAssertTrue(app.staticTexts["No cooling in the west lobby"].firstMatch.exists)
        copySymptom.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.88)).tap()
        XCTAssertTrue(app.staticTexts["Symptom copied"].firstMatch.waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons[banner].firstMatch.isHittable)
        // The gap between the two lines must open Sync as well.
        let status = app.buttons[banner].firstMatch
        status.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
        XCTAssertTrue(app.staticTexts["1 waiting"].firstMatch.waitForExistence(timeout: 15))
        XCTAssertFalse(app.buttons["Saved drafts"].firstMatch.exists, "Queued note returned as a draft")
        tap("Back")
        XCTAssertTrue(app.staticTexts["Is the fan running?"].firstMatch.waitForExistence(timeout: 15))
        tap("Back")
        XCTAssertTrue(app.buttons["Continue diagnosis"].firstMatch.waitForExistence(timeout: 15))
        tap("Back")
        tap("Library")
        tap("Open manual")
        let saved = "Showing the last saved copy. Reconnect to check for updates."
        XCTAssertTrue(app.staticTexts[saved].firstMatch.waitForExistence(timeout: 30))
        XCTAssertTrue(app.staticTexts["AR-48 operating limits"].firstMatch.waitForExistence(timeout: 30))
        capture("34-saved-page")
        tap("Back")
        XCTAssertTrue(app.buttons["Open manual"].firstMatch.waitForExistence(timeout: 30))
    }

    @MainActor
    private func replayPendingNote() async throws {
        try await checkSavedPages()
        tap(pendingNoteBanner)
        XCTAssertTrue(reveal(app.staticTexts["AWAITING CONFIRMATION"].firstMatch).waitForExistence(timeout: 30))
        XCTAssertTrue(reveal(app.staticTexts["Vent checked"].firstMatch).waitForExistence(timeout: 30))
        try await fixture("/__field/await-offline-poll", ["checked": true])
        let sync = touchTarget("Sync now")
        XCTAssertTrue(app.staticTexts["Vent checked"].firstMatch.exists)
        capture("35-pending-note")
        try await fixture("/__field/sync-on-refresh", ["ready": true])
        sync.tap()
        XCTAssertTrue(app.staticTexts["All changes sent"].firstMatch.waitForExistence(timeout: 30))
        try await fixture("/__field/result", ["replayed": true])
        XCTAssertFalse(app.buttons["Saved drafts"].firstMatch.exists, "Sent note returned as a draft")
        capture("36-replayed")
        tap("Back")
        tap("Day")
        tap(currentJobButton)
        XCTAssertTrue(app.buttons["Continue diagnosis"].firstMatch.waitForExistence(timeout: 30))
    }

    @MainActor
    private func checkLiveProgress() async throws {
        // The server withholds the first check until the progress event reaches the screen.
        let stage = app.descendants(matching: .any).matching(
            NSPredicate(format: "label CONTAINS %@", "Searching the manual")
        ).firstMatch
        XCTAssertTrue(stage.waitForExistence(timeout: 25))
        XCTAssertFalse(app.staticTexts["Is the freezer display lit?"].firstMatch.exists)
        capture("92-live-progress")
        try await fixture("/__field/release-check", ["streaming": true])
        XCTAssertTrue(app.staticTexts["Is the freezer display lit?"].waitForExistence(timeout: 30))
        XCTAssertFalse(app.staticTexts["Outdated notification"].firstMatch.exists)
    }

    @MainActor
    private func checkSavedPages() async throws {
        for (id, title, number) in [("page", "Specifications", 3), ("fault", "Fault codes", 4)] {
            let identifier = "reference-" + id
            let row = reveal(identifier)
            ready(row, title)
            XCTAssertTrue(row.label.contains(title))
            XCTAssertTrue(row.label.contains("Page \(number)"))
            XCTAssertTrue(row.label.contains("AR-48 Service Manual"))
            XCTAssertTrue(row.label.contains("Text saved"))
            // The phone must accept one tap while the account check waits.
            if number == 4 { try await fixture("/__field/hold-offline-poll", ["held": true]) }
            row.tap()
            XCTAssertTrue(app.staticTexts["Manual page"].firstMatch.waitForExistence(timeout: 15))
            if number == 4 { try await fixture("/__field/resume-offline-poll", ["held": true]) }
            if number == 3 {
                let warning = app.staticTexts["Follow the manufacturer’s safety procedures."].firstMatch
                XCTAssertTrue(warning.waitForExistence(timeout: 15))
                let next = reveal("Next page")
                ready(next, "Next page")
                next.tap()
            }
            let caution = app.staticTexts["Check the unit model before using this table."].firstMatch
            XCTAssertTrue(caution.waitForExistence(timeout: 15))
            tap("Back")
            // No swipe on return. Even after Next page, restore the row originally chosen.
            // Read both frames from the same instant. Five separate queries can
            // exhaust the wait on a busy simulator even when the row is visible.
            let list = app.scrollViews.firstMatch
            let returned = XCTNSPredicateExpectation(
                predicate: NSPredicate { object, _ in
                    guard let scroll = object as? XCUIElement, let view = try? scroll.snapshot() else {
                        return false
                    }
                    var pending = view.children
                    while let item = pending.popLast() {
                        if item.elementType == .button && item.identifier == identifier {
                            let frame = item.frame
                            return !frame.isEmpty && frame.minY >= view.frame.minY - 1
                                && frame.maxY <= view.frame.maxY + 1 && row.isHittable
                        }
                        pending.append(contentsOf: item.children)
                    }
                    return false
                }, object: list)
            await fulfillment(of: [returned], timeout: 15)
            capture(number == 3 ? "90-specifications" : "91-fault-codes")
        }
    }

    private func saveReportEdit(_ suffix: String) {
        tap("Edit report")
        let cause = app.descendants(matching: .any).matching(identifier: "root_cause").firstMatch
        // The middle of the prefilled field can put the caret inside a word.
        focus(cause, "Confirmed cause", at: true)
        cause.typeText(" " + suffix)
        let save = app.buttons["Save edits"].firstMatch
        XCTAssertTrue(save.waitForExistence(timeout: 10))
        XCTAssertTrue(save.isHittable)
        if suffix == "at filter" {
            capture("45-typing-report")
            tap("dismiss-keyboard")
            let work = app.descendants(matching: .any).matching(identifier: "action").firstMatch
            let label = "Work performed · Customer update"
            focus(reveal(work), label)
            XCTAssertEqual(work.label, label)
            checkFocusedEditor(work, label)
            XCTAssertTrue(save.isHittable)
            tap("dismiss-keyboard")
            tap("Cancel")
            let discard = app.alerts["Discard report edits?"]
            XCTAssertTrue(discard.waitForExistence(timeout: 10))
            discard.buttons["Keep editing"].tap()
            XCTAssertTrue(save.isHittable)
            let cancel = app.buttons["Cancel"].firstMatch
            XCTAssertTrue(cancel.isHittable)
            XCTAssertEqual(cancel.frame.height, save.frame.height, accuracy: 1)
            let gap = max(save.frame.minX - cancel.frame.maxX, save.frame.minY - cancel.frame.maxY)
            XCTAssertGreaterThanOrEqual(gap, 7.5)
            capture("46-report-actions")
        }
        // The second edit opens the confirmation while the field is focused.
        tap("Save edits")
        let alert = app.alerts["Save edits?"]
        XCTAssertTrue(alert.waitForExistence(timeout: 30))
        if suffix == "at filter" {
            XCTAssertTrue(alert.buttons["Save edits"].isHittable)
            capture("110-report-review")
        }
        alert.buttons["Save edits"].tap()
    }

    @MainActor
    private func checkLeadReply() async throws {
        func openHelp() {
            let lead = reveal("Ask a lead")
            ready(lead, "Ask a lead")
            lead.tap()
        }

        // Stopping the check did not create a question. Only an explicit send can do that.
        openHelp()
        tap("Jo Field · Lead")
        type("question", "Review panel access")
        tap("Send question")
        let sent = app.staticTexts["Waiting for acknowledgement."].firstMatch
        XCTAssertTrue(sent.waitForExistence(timeout: 30))
        _ = touchTarget("Cancel request")
        try await fixture("/__field/hold-job", ["ready": false, "requested": false])
        try await fixture("/__field/await-reply", ["checking": true])
        XCTAssertTrue(app.staticTexts["Review panel access"].firstMatch.exists)
        let requestedAt = app.staticTexts["SENT · 1 JUL 2026 · 07:20 CDT"].firstMatch
        let repliedAt = app.staticTexts["REPLY FROM JO FIELD · 07:22 CDT"].firstMatch
        XCTAssertTrue(requestedAt.exists)
        capture("103-waiting-lead")
        tap("Cancel request")
        let prompt = app.alerts["Cancel request?"]
        XCTAssertTrue(prompt.waitForExistence(timeout: 10))
        prompt.buttons["Go back"].tap()
        XCTAssertTrue(sent.waitForExistence(timeout: 10))
        try await fixture("/__field/acknowledge", ["acknowledged": true])
        XCTAssertTrue(app.staticTexts["Waiting for a reply."].firstMatch.waitForExistence(timeout: 30))
        XCTAssertTrue(app.staticTexts["Acknowledged · 07:21 CDT"].firstMatch.exists)
        capture("104-acknowledged")
        try await fixture("/__field/answer", ["answered": true])
        let answer = app.staticTexts["Call me to review the panel."].firstMatch
        // Wait across the real 20-second interval. Do not refresh manually.
        XCTAssertTrue(answer.waitForExistence(timeout: 40))
        XCTAssertTrue(requestedAt.exists)
        XCTAssertTrue(repliedAt.exists)
        XCTAssertFalse(app.buttons["Cancel request"].exists)
        capture("105-lead-reply")
        app.terminate()
        try await fixture("/__field/disconnect", ["connected": false])
        app.launch()
        tap("Review safety stop")
        openHelp()
        XCTAssertTrue(app.staticTexts["Saved replies"].firstMatch.waitForExistence(timeout: 30))
        XCTAssertTrue(answer.waitForExistence(timeout: 10))
        XCTAssertTrue(requestedAt.exists)
        XCTAssertTrue(repliedAt.exists)
        for action in ["Jo Field · Lead", "Cancel request", "Send question"] {
            XCTAssertFalse(app.buttons[action].exists)
        }
        capture("106-saved-reply")
        try await fixture("/__field/reconnect", ["connected": true])
    }

    @MainActor
    private func checkSafetyStop() async throws {
        func start() {
            app.launch()
            XCTAssertTrue(app.staticTexts["Your day"].waitForExistence(timeout: 30))
        }
        func review(_ message: String, _ image: String) {
            tap("Review safety stop")
            let stop = "Safety stop. Do not perform this check. Consult your lead."
            ready(reveal(app.staticTexts[stop].firstMatch), stop)
            ready(reveal(app.staticTexts[message].firstMatch), message)
            XCTAssertFalse(app.staticTexts["Is the fan running?"].exists)
            XCTAssertFalse(app.buttons["Skip or report a concern"].exists)
            XCTAssertFalse(app.buttons["Submit answer"].exists)
            capture(image)
        }

        app.terminate()
        app.launchArguments = []
        start()
        tap(currentJobButton)
        tap("Continue diagnosis")
        XCTAssertTrue(app.staticTexts["Is the fan running?"].firstMatch.waitForExistence(timeout: 30))
        let options = reveal("Skip or report a concern")
        ready(options, "Skip options")
        options.tap()
        let unsafe = reveal("Not safe to do")
        ready(unsafe, "Unsafe check")
        unsafe.tap()
        let action = reveal("Stop and skip unsafe check")
        ready(action, "Stop unsafe check")
        try await fixture("/__field/disconnect", ["connected": false])
        action.tap()
        let banner = app.buttons["Offline · 1 waiting"].firstMatch
        XCTAssertTrue(banner.waitForExistence(timeout: 30))
        app.terminate()
        try await fixture("/__field/safety-result", ["recorded": false])
        start()
        XCTAssertTrue(banner.waitForExistence(timeout: 30))
        _ = touchTarget("Review safety stop")
        capture("100-offline-stop")
        review("Safety report awaiting confirmation.", "101-unconfirmed-stop")
        app.terminate()
        try await fixture("/__field/reconnect", ["connected": true])
        start()
        review("Safety report recorded on this visit.", "102-recorded-stop")
        try await fixture("/__field/safety-result", ["recorded": true])
    }

    @MainActor
    func testFaultResults() throws {
        continueAfterFailure = false
        app.launch()
        XCTAssertTrue(app.buttons["Send code"].firstMatch.waitForExistence(timeout: 30))
        type("email", "alex@example.test")
        tap("Send code")
        let code = app.textFields["code"].firstMatch
        focus(code, "Email code")
        code.typeText("123456")
        let day = app.staticTexts["Your day"].firstMatch
        let query = app.textFields["q"].firstMatch
        let second = NSPredicate(format: "identifier BEGINSWITH %@ AND label CONTAINS %@", "match-", "A1851")
        let firstWords = String(repeating: "Fan cycles after a restart. ", count: 5)
        let shouldFind = false
        let expected = ["East probe reads FL-003.20.", "West probe reads FL-003.21."]
        func run(_ tag: String) {
            XCTAssertTrue(day.waitForExistence(timeout: 45))
            touchTarget("Find a job").tap()
            XCTAssertTrue(query.waitForExistence(timeout: 30))
            XCTAssertTrue(keyboardDone.waitForExistence(timeout: 15))
            query.typeText("fl-003.")
            XCTAssertTrue(app.staticTexts["2 matches"].waitForExistence(timeout: 30))
            XCTAssertTrue(keyboardDone.exists)
            capture(tag + "-editing")
            keyboardDone.tap()
            XCTAssertTrue(keyboardDone.waitForNonExistence(timeout: 15))
            let first = app.buttons[bakeryMatchButton].firstMatch
            XCTAssertTrue(first.waitForExistence(timeout: 15))
            capture(tag + "-top")
            let east = first.label
            let other = app.buttons.matching(second).firstMatch
            for _ in 0..<6 {
                if other.exists && other.frame.maxY <= app.frame.maxY - 35 { break }
                app.swipeUp(velocity: .slow)
            }
            XCTAssertTrue(other.exists)
            let west = other.label
            capture(tag + "-bottom")
            print("DDPanel \(tag) first \(east)")
            print("DDPanel \(tag) second \(west)")
            XCTAssertTrue(east.contains("Serial number A1850") && west.contains("Serial number A1851"))
            XCTAssertFalse(east.contains(expected[1]) || west.contains(expected[0]))
            XCTAssertEqual(east.contains(expected[0]), shouldFind)
            XCTAssertEqual(west.contains(expected[1]), shouldFind)
            XCTAssertEqual(east.contains(firstWords.trimmingCharacters(in: .whitespaces)), !shouldFind)
            XCTAssertEqual(west.contains(firstWords.trimmingCharacters(in: .whitespaces)), !shouldFind)
        }
        run("01-regular")
        app.terminate()
        app.launchArguments = ["-UIPreferredContentSizeCategoryName", UIContentSizeCategory.accessibilityLarge.rawValue]
        app.launch()
        run("02-large")
    }

    func testContinueLongNote() async throws {
        continueAfterFailure = false
        app.launch()
        XCTAssertTrue(app.buttons["Send code"].firstMatch.waitForExistence(timeout: 30))
        type("email", "alex@example.test")
        tap("Send code")
        let code = app.textFields["code"].firstMatch
        focus(code, "Email code")
        code.typeText("123456")
        XCTAssertTrue(app.staticTexts["Your day"].firstMatch.waitForExistence(timeout: 30))
        let field = app.descendants(matching: .any).matching(identifier: "visit-note-input").firstMatch
        let hide = app.buttons["Hide keyboard"].firstMatch
        let close = app.buttons["Close note"].firstMatch
        let save = app.buttons["visit-note-save"].firstMatch
        let keyboard = app.keyboards.firstMatch
        let info = app.staticTexts["Closing keeps this draft on your phone. Saved notes go in your team’s visit log."].firstMatch
        var problems = [String]()
        func expectNote(_ text: String, _ stage: String, line: UInt = #line) {
            let match = NSPredicate(format: "identifier == %@ AND value == %@", "visit-note-input", text)
            if !app.descendants(matching: .any).matching(match).firstMatch.waitForExistence(timeout: 20) {
                capture("08-wrong-" + stage)
                print("DDPanel unexpected value", stage, field.value as? String ?? "none", "expected", text)
                XCTFail("Expected draft " + text, line: line)
            }
        }
        func keyboardUp() {
            XCTAssertTrue(hide.waitForExistence(timeout: 15))
            XCTAssertTrue(keyboard.waitForExistence(timeout: 15))
        }
        func inspect(_ stage: String) {
            keyboardUp()
            XCTAssertTrue(save.waitForExistence(timeout: 10))
            capture(stage)
            let edge = keyboard.frame.minY
            print("DDPanel", stage, field.frame, "save", save.frame, "keyboard", edge)
            print("DDPanel", stage, "caret", field.elementType.rawValue, hide.value as? String ?? "n/a")
            for item in [hide, close, save] {
                if !item.isHittable || item.frame.height < 44 || item.frame.maxY > edge + 0.5 {
                    problems.append(stage + " " + item.label + " clipped")
                }
            }
            if stage != "01-typed" && stage != "11-before" {
                let heading = app.descendants(matching: .any).matching(identifier: "visit-note-heading").firstMatch
                if heading.exists {
                    print("DDPanel", stage, "heading", heading.label, heading.frame, "window", app.frame)
                } else {
                    print("DDPanel", stage, "fallback label", app.staticTexts["Team note"].firstMatch.exists)
                }
                if !heading.exists || heading.label != "Team note" || heading.frame.minY < 0
                    || heading.frame.maxY > field.frame.minY || heading.frame.minX < 0 || heading.frame.maxX > app.frame.maxX
                {
                    problems.append(stage + " missing audience")
                }
                if info.exists { problems.append(stage + " expected the short heading only") }
            }
            if info.exists {
                let area = info.frame
                print("DDPanel", stage, "guidance", area)
                if area.minY < edge && area.maxY > edge + 0.5 {
                    problems.append(stage + " incomplete draft guidance")
                }
            }
        }
        func hideAndReview(_ expected: String, _ key: String) {
            keyboardUp()
            let before = Date()
            tap("Hide keyboard")
            XCTAssertTrue(keyboard.waitForNonExistence(timeout: 10))
            XCTAssertFalse(hide.exists)
            expectNote(expected, key)
            XCTAssertTrue(close.isHittable)
            XCTAssertTrue(save.isEnabled)
            XCTAssertTrue(save.isHittable)
            let ms = Int(-before.timeIntervalSinceNow * 1000)
            print("DDPanel closed", key, ms, "ms including test queries", field.frame)
            capture(key)
        }
        tap("Continue visit")
        tap("Note")
        keyboardUp()
        field.typeText("Vent")
        expectNote("Vent", "first")
        tap("Close note")
        XCTAssertTrue(close.waitForNonExistence(timeout: 10))
        tap("More actions")
        tap("Add note")
        keyboardUp()
        expectNote("Vent","restored")
        field.typeText(" checked")
        expectNote("Vent checked","appended")
        inspect("11-before")
        hideAndReview("Vent checked", "12-after")
        for index in 1...3 {
            field.coordinate(withNormalizedOffset: CGVector(dx: 0.96, dy: 0.11)).tap()
            keyboardUp()
            app.typeText("Z")
            expectNote("Vent checkedZ","append")
            app.typeText(XCUIKeyboardKey.delete.rawValue)
            expectNote("Vent checked","unchanged")
            hideAndReview("Vent checked", "13-again-\(index)")
        }
        tap("Close note")
        XCTAssertTrue(close.waitForNonExistence(timeout: 10))
        app.terminate()
        app.launch()
        tap("Continue visit")
        tap("Note")
        keyboardUp()
        expectNote("Vent checked", "cold-start")
        hideAndReview("Vent checked", "14-restored")
        field.coordinate(withNormalizedOffset: CGVector(dx: 0.96, dy: 0.11)).tap()
        keyboardUp()
        app.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: "Vent checked".count))
        let gone = XCTNSPredicateExpectation(
            predicate: NSPredicate { _, _ in
                field.exists && (field.value as? String ?? "").isEmpty && save.exists && !save.isEnabled
            }, object: field)
        XCTAssertEqual(XCTWaiter.wait(for: [gone], timeout: 15), .completed)
        tap("Close note")
        XCTAssertTrue(close.waitForNonExistence(timeout: 10))
        app.terminate()
        app.launch()
        XCTAssertTrue(app.staticTexts["Your day"].waitForExistence(timeout: 30))
        let note = "Vent clear with guards in place and fan checked in zone "
        tap("Continue visit")
        tap("Note")
        keyboardUp()
        app.typeText(note)
        expectNote(note, "typed")
        inspect("01-typed")
        tap("Close note")
        XCTAssertTrue(close.waitForNonExistence(timeout: 10))
        app.terminate()
        app.launchArguments = [
            "-UIPreferredContentSizeCategoryName", UIContentSizeCategory.accessibilityExtraExtraExtraLarge.rawValue,
        ]
        app.launch()
        tap("Continue visit")
        tap("Note")
        keyboardUp()
        expectNote(note, "first")
        try await Task.sleep(for: .milliseconds(450))
        inspect("02-restored")
        // Type into the current responder. Tapping the field would place the caret.
        app.typeText("42")
        expectNote(note + "42", "continued")
        inspect("03-continued")
        tap("Close note")
        XCTAssertTrue(close.waitForNonExistence(timeout: 10))
        tap("More actions")
        tap("Add note")
        keyboardUp()
        expectNote(note + "42", "again")
        try await Task.sleep(for: .milliseconds(450))
        inspect("04-reopened")
        app.typeText("A")
        expectNote(note + "42A", "appended")
        inspect("05-appended")
        for index in 1...4 {
            tap("Close note")
            XCTAssertTrue(close.waitForNonExistence(timeout: 10))
            if !index.isMultiple(of: 2) {
                app.terminate()
                app.launchArguments = [
                    "-UIPreferredContentSizeCategoryName", UIContentSizeCategory.accessibilityExtraExtraExtraLarge.rawValue,
                ]
                app.launch()
                tap("Continue visit")
            }
            if index.isMultiple(of: 2) {
                tap("More actions")
                tap("Add note")
            } else {
                tap("Note")
            }
            keyboardUp()
            expectNote(note + "42A", "repeat-\(index)")
            try await Task.sleep(for: .milliseconds(450))
            inspect("07-repeat-\(index)")
            if index.isMultiple(of: 2) {
                app.typeText("Z")
                expectNote(note + "42AZ", "append-\(index)")
                app.typeText(XCUIKeyboardKey.delete.rawValue)
                expectNote(note + "42A", "undo-\(index)")
            }
        }
        tap("Hide keyboard")
        XCTAssertTrue(keyboard.waitForNonExistence(timeout: 10))
        expectNote(note + "42A", "review")
        XCTAssertTrue(info.waitForExistence(timeout: 10))
        capture("06-review")
        print("DDPanel sample", problems)
        tap("Close note")
        XCTAssertTrue(close.waitForNonExistence(timeout: 10))
        tap("Note")
        keyboardUp()
        expectNote(note + "42A", "before cleanup")
        app.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: note.count + 3))
        func empty() {
            let cleared = XCTNSPredicateExpectation(
                predicate: NSPredicate { _, _ in
                    field.exists && (field.value as? String ?? "").isEmpty && save.exists && !save.isEnabled
                }, object: field)
            if XCTWaiter.wait(for: [cleared], timeout: 15) != .completed {
                print("DDPanel remaining", field.value as? String ?? "nil", save.isEnabled)
                capture("09-leftover")
                XCTFail("Expected an empty editor and disabled Save")
            }
        }
        empty()
        app.typeText("42")
        expectNote("42", "short")
        tap("Hide keyboard")
        XCTAssertTrue(keyboard.waitForNonExistence(timeout: 10))
        field.coordinate(withNormalizedOffset: CGVector(dx: 0.01, dy: 0.10)).tap()
        keyboardUp()
        app.typeText("1")
        expectNote("142", "prefix")
        capture("08-before-number")
        field.coordinate(withNormalizedOffset: CGVector(dx: 0.93, dy: 0.10)).tap()
        app.typeText("3")
        expectNote("1423", "suffix")
        capture("09-after-number")
        app.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: 4))
        empty()
        tap("Close note")
        XCTAssertTrue(close.waitForNonExistence(timeout: 10))
        app.terminate()
        app.launchArguments = []
        app.launch()
        XCTAssertTrue(app.staticTexts["Your day"].waitForExistence(timeout: 30))
        checkRestoredNote()
        print("DDPanel final", problems)
        XCTAssertTrue(problems.isEmpty, problems.joined(separator: ", "))
    }

    @MainActor
    func testFieldScreens() async throws {
        continueAfterFailure = false
        app.resetAuthorizationStatus(for: .microphone)
        app.launch()
        let login = app.buttons["Send code"].firstMatch.waitForExistence(timeout: 20)
        capture("01-login")
        if !login { print("Initial screen", app.debugDescription) }
        XCTAssertTrue(login, "A fresh simulator must show the sign-in form")
        XCTAssertTrue(app.staticTexts["We’ll email you a six-digit code."].firstMatch.exists)
        if app.frame.height >= 667 {
            let privacy = app.buttons["Data & privacy"].firstMatch
            XCTAssertTrue(privacy.isHittable)
            XCTAssertLessThanOrEqual(privacy.frame.maxY, app.frame.maxY - 4)
        }
        type("email", "alex@example.test")
        let workEmail = app.textFields["email"].firstMatch
        focus(workEmail, "Work email", at: true)
        workEmail.typeText(XCUIKeyboardKey.delete.rawValue)
        tap("dismiss-keyboard")
        tap("Send code")
        type("code", "12")
        tap("Change email")
        focus(workEmail, "Work email", at: true)
        XCTAssertEqual(workEmail.value as? String, "alex@example.tes")
        workEmail.typeText("t")
        tap("dismiss-keyboard")
        tap("Send code")
        let code = app.textFields["code"].firstMatch
        focus(code, "Email code")
        XCTAssertTrue(app.staticTexts["alex@example.test"].exists)
        let fresh = code.value as? String ?? ""
        XCTAssertTrue(fresh.isEmpty || fresh == code.placeholderValue)
        code.typeText("654321")
        let warning = app.staticTexts.matching(
            NSPredicate(
                format: "label IN %@",
                [
                    "Enter the newest code sent to the address above.", "Try the latest code.",
                ])
        ).firstMatch
        XCTAssertTrue(warning.waitForExistence(timeout: 30))
        XCTAssertTrue(app.staticTexts["alex@example.test"].exists)
        // The app shows Done while a field has focus, even with a hardware keyboard.
        XCTAssertTrue(keyboardDone.waitForExistence(timeout: 10))
        let digits = code.value as? String ?? ""
        XCTAssertTrue(digits.isEmpty || digits == code.placeholderValue)
        capture("31-code-rejected")
        code.typeText("123456")
        XCTAssertTrue(app.staticTexts["Your day"].waitForExistence(timeout: 30))
        let visitAction = touchTarget("Continue visit")
        XCTAssertGreaterThanOrEqual(visitAction.frame.height, 60 - 0.000_001)
        XCTAssertTrue((visitAction.value as? String)?.contains("WO-1042 · Civic Center") == true)
        XCTAssertTrue(app.buttons["Open profile"].firstMatch.waitForExistence(timeout: 10))
        let history = touchTarget("History")
        if app.frame.height == 667 {
            XCTAssertEqual(history.frame.midY, touchTarget("Find a job").frame.midY, accuracy: 2)
        }
        capture("02-day")
        try await checkRestoredDay()
        findJob()
        checkRestoredNote()
        tap("Continue visit")
        XCTAssertTrue(app.staticTexts["Aero AR-48. Serial number A1452"].firstMatch.waitForExistence(timeout: 30))
        XCTAssertTrue(app.buttons["Enter reading"].waitForExistence(timeout: 30))
        // Return to the same assignment. A single tap in the empty trailing
        // padding must work just as the first tap in the center did.
        tap("Back")
        XCTAssertTrue(app.staticTexts["Your day"].waitForExistence(timeout: 30))
        let resume = touchTarget("Continue visit")
        XCTAssertTrue((resume.value as? String)?.contains("WO-1042 · Civic Center") == true)
        resume.coordinate(withNormalizedOffset: CGVector(dx: 0.94, dy: 0.8)).tap()
        XCTAssertTrue(app.buttons["Enter reading"].waitForExistence(timeout: 30))
        tap("View issue photo 1 of 2")
        XCTAssertTrue(app.buttons["Zoom in"].firstMatch.waitForExistence(timeout: 30))
        let previousPhoto = app.buttons["Previous photo"].firstMatch
        let nextPhoto = app.buttons["Next photo"].firstMatch
        for arrow in [previousPhoto, nextPhoto] {
            XCTAssertTrue(arrow.exists)
            XCTAssertGreaterThanOrEqual(min(arrow.frame.width, arrow.frame.height), 48)
        }
        checkPhotoArrow(previousPhoto, enabled: false)
        checkPhotoArrow(nextPhoto, enabled: true)
        tap("Next photo")
        XCTAssertTrue(app.staticTexts["Issue photo 2 of 2"].waitForExistence(timeout: 30))
        XCTAssertTrue(app.buttons["Zoom in"].firstMatch.waitForExistence(timeout: 30))
        checkPhotoArrow(previousPhoto, enabled: true)
        checkPhotoArrow(nextPhoto, enabled: false)
        capture("24-evidence")
        tap("Previous photo")
        XCTAssertTrue(app.staticTexts["Issue photo 1 of 2"].waitForExistence(timeout: 30))
        XCTAssertFalse(previousPhoto.isEnabled)
        XCTAssertTrue(nextPhoto.isEnabled)
        tap("Done")
        tap("Back")
        tap(currentJobButton)
        XCTAssertTrue(app.buttons["Continue diagnosis"].firstMatch.waitForExistence(timeout: 30))
        XCTAssertEqual(touchTarget("Open in Maps").value as? String, "120 Market Street")
        let copyAddress = touchTarget("Copy address")
        capture("03-job")
        // Hit the padding below the lettering. A tall layout alone may only expose the label.
        copyAddress.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.88)).tap()
        XCTAssertTrue(app.staticTexts["Address copied"].waitForExistence(timeout: 10))
        tap("Continue diagnosis")
        let measurement = app.buttons["Enter reading"].firstMatch
        XCTAssertTrue(measurement.waitForExistence(timeout: 30))
        capture("04-visit")
        // Check before any helper can scroll the safety action into view.
        let safety = app.buttons["Skip or report a concern"].firstMatch
        XCTAssertTrue(safety.waitForExistence(timeout: 10))
        XCTAssertTrue(measurement.isHittable && safety.isHittable)
        XCTAssertGreaterThanOrEqual(measurement.frame.height, minimumTouchExtent)
        XCTAssertGreaterThanOrEqual(safety.frame.height, minimumTouchExtent)
        XCTAssertLessThanOrEqual(measurement.frame.maxY, safety.frame.minY)
        XCTAssertLessThanOrEqual(safety.frame.maxY, app.frame.maxY)
        tap("Visit log")
        XCTAssertTrue(app.staticTexts["DIAGNOSIS ACTIVE · READ ONLY"].firstMatch.waitForExistence(timeout: 15))
        XCTAssertTrue(
            app.staticTexts["Current unit · Aero · AR-48 · A1452"].firstMatch.waitForExistence(timeout: 15))
        XCTAssertFalse(app.buttons["Note"].exists)
        XCTAssertFalse(app.buttons["More actions"].exists)
        capture("47-visit-log")
        tap("Back")
        tap("Enter reading")
        tap("5")
        tap("4")
        tap("4")
        tap("4")
        let meterHint = app.descendants(matching: .any).matching(
            NSPredicate(format: "label CONTAINS %@", "Check value and unit")
        ).firstMatch
        XCTAssertTrue(meterHint.waitForExistence(timeout: 10))
        let saveReading = app.buttons["Save reading"].firstMatch
        XCTAssertTrue(saveReading.waitForExistence(timeout: 10))
        XCTAssertFalse(saveReading.isEnabled)
        let limits = app.staticTexts["Entry limits are -459.67 to 2500 °F."].firstMatch
        XCTAssertTrue(limits.waitForExistence(timeout: 10))
        let key = app.buttons["4"].firstMatch
        let keyY = key.frame.midY
        if app.frame.height >= 667 {
            XCTAssertLessThanOrEqual(saveReading.frame.maxY, app.frame.maxY - 4)
        }
        capture("96-meter-correction")
        tap("°C")
        XCTAssertTrue(app.staticTexts["Entry limits are -273.15 to 1370 °C."].waitForExistence(timeout: 10))
        XCTAssertTrue(app.staticTexts["5444 °C"].firstMatch.exists)
        XCTAssertFalse(limits.exists)
        XCTAssertFalse(saveReading.isEnabled)
        XCTAssertEqual(key.frame.midY, keyY, accuracy: 1)
        if app.frame.height >= 667 {
            XCTAssertLessThanOrEqual(saveReading.frame.maxY, app.frame.maxY - 4)
        }
        capture("111-meter-celsius")
        tap("°F")
        XCTAssertTrue(limits.waitForExistence(timeout: 10))
        tap("Delete last digit")
        // Removing one digit makes this a valid but unusual reading.
        // Check the result of each tap without retrying either edit.
        XCTAssertTrue(app.staticTexts["544 °F"].firstMatch.waitForExistence(timeout: 10))
        let unusual = app.buttons["Confirm unusual reading"].firstMatch
        XCTAssertTrue(unusual.waitForExistence(timeout: 10))
        XCTAssertFalse(saveReading.exists)
        tap("Delete last digit")
        XCTAssertTrue(app.staticTexts["54 °F"].firstMatch.waitForExistence(timeout: 10))
        XCTAssertFalse(unusual.exists)
        XCTAssertTrue(saveReading.waitForExistence(timeout: 10))
        XCTAssertTrue(saveReading.isEnabled)
        XCTAssertFalse(meterHint.exists)
        XCTAssertFalse(limits.exists)
        XCTAssertEqual(key.frame.midY, keyY, accuracy: 1)
        capture("05-reading")
        try await offlineMeter(keyY: keyY)
        tap("Save reading")
        XCTAssertTrue(app.staticTexts["Is the fan running?"].waitForExistence(timeout: 30))
        // Check the first screen without using the scrolling helpers.
        let yes = app.buttons["Yes"].firstMatch
        let no = app.buttons["No"].firstMatch
        let concern = app.buttons["Skip or report a concern"].firstMatch
        for button in [yes, no, concern] {
            XCTAssertTrue(button.isHittable && button.isEnabled)
            XCTAssertGreaterThanOrEqual(button.frame.height, minimumTouchExtent)
            XCTAssertTrue(app.frame.contains(button.frame))
        }
        XCTAssertEqual(yes.frame.width, no.frame.width, accuracy: 1)
        XCTAssertEqual(yes.frame.midY, no.frame.midY, accuracy: 1)
        XCTAssertLessThan(yes.frame.maxX, no.frame.minX)
        XCTAssertLessThan(yes.frame.maxY, concern.frame.minY)
        capture("06-next-step")
        let previousReading = touchTarget("Correct last result")
        XCTAssertEqual(previousReading.value as? String, "Last reading · 54 °F")
        tap("Ask a lead")
        XCTAssertTrue(app.staticTexts["Choose a lead"].waitForExistence(timeout: 30))
        capture("07-help")
        tap("Back")
        try lostNoteReceipt()
        try await replayPendingNote()
        tap("Leave a follow-up")
        XCTAssertTrue(app.staticTexts["Why is this open?"].waitForExistence(timeout: 30))
        capture("08-follow-up")
        _ = reveal("Choose update date")
        touchTarget("Choose update date").tap()
        XCTAssertTrue(app.buttons["Cancel"].waitForExistence(timeout: 15))
        capture("109-update-date")
        tap("Cancel")
        XCTAssertTrue(app.buttons["Choose update date"].waitForExistence(timeout: 15))
        let due = app.textFields["update_by"]
        XCTAssertTrue(due.waitForExistence(timeout: 5))
        let savedDate = due.value as? String ?? ""
        XCTAssertTrue(savedDate.isEmpty || savedDate == due.placeholderValue)
        tap("Back")
        tap("Aero · AR-48 · A1452")
        XCTAssertTrue(app.buttons["View report"].waitForExistence(timeout: 30))
        capture("09-equipment")
        tap("View nameplate")
        touchTarget("Zoom in").tap()
        capture("23-zoom")
        _ = touchTarget("Zoom out")
        touchTarget("Reset").tap()
        touchTarget("Done").coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.88)).tap()
        tap("Unit manuals")
        XCTAssertTrue(app.staticTexts["Aero AR-48"].firstMatch.waitForExistence(timeout: 30))
        XCTAssertTrue(app.buttons["Open manual"].firstMatch.waitForExistence(timeout: 30))
        capture("32-unit-manual")
        tap("Open manual")
        XCTAssertTrue(app.staticTexts["Manual page"].waitForExistence(timeout: 30))
        XCTAssertTrue(app.staticTexts["AR-48 operating limits"].firstMatch.waitForExistence(timeout: 30))
        tap("Back")
        XCTAssertTrue(app.staticTexts["Aero AR-48"].firstMatch.waitForExistence(timeout: 30))
        tap("Back")
        tap("View report")
        XCTAssertTrue(reveal(app.staticTexts["After · 54 °F"].firstMatch).waitForExistence(timeout: 30))
        capture("10-report")
        XCTAssertFalse(app.staticTexts["Report synced"].exists, "Opening a past report is not a save")
        XCTAssertTrue(reveal(app.staticTexts["FL-12 · Quantity 1"].firstMatch).waitForExistence(timeout: 10))
        ready(reveal("Copy customer update"), "Customer copy")
        XCTAssertFalse(app.buttons["Copy office notes"].exists)
        capture("107-customer-update")
        touchTarget("Copy customer update").tap()
        let customerCopied = app.staticTexts["Customer update copied"].firstMatch
        XCTAssertTrue(customerCopied.waitForExistence(timeout: 15))
        let office = reveal("Office notes")
        ready(office, "Office notes")
        office.tap()
        ready(reveal("Copy office notes"), "Office copy")
        capture("108-office-notes")
        touchTarget("Copy office notes").tap()
        XCTAssertTrue(app.staticTexts["Office notes copied"].firstMatch.waitForExistence(timeout: 15))
        XCTAssertFalse(customerCopied.exists)
        tap("Visit log")
        XCTAssertTrue(app.staticTexts["Can’t reach it"].firstMatch.waitForExistence(timeout: 30))
        let skipNote = app.staticTexts["Locked door to PANEL_A."].firstMatch
        ready(reveal(skipNote), "Note on a skipped step")
        capture("98-skip-note")
        XCTAssertTrue(reveal(app.staticTexts["RTU_2 is set to COOL."].firstMatch).waitForExistence(timeout: 10))
        tap("Back")
        XCTAssertTrue(app.staticTexts["Service report"].waitForExistence(timeout: 30))
        tap("Edit report")
        XCTAssertEqual(
            app.state, .runningForeground, "The editor must keep the report screen alive during navigation.")
        XCTAssertTrue(
            app.descendants(matching: .any).matching(identifier: "root_cause").firstMatch.waitForExistence(
                timeout: 30))
        capture("11-edit")
        tap("Back")
        XCTAssertTrue(app.staticTexts["Restricted airflow"].waitForExistence(timeout: 30))
        saveReportEdit("at filter")
        XCTAssertTrue(app.staticTexts["Service report"].waitForExistence(timeout: 30))
        let savedCause = "Restricted airflow at filter"
        XCTAssertTrue(app.staticTexts[savedCause].waitForExistence(timeout: 30))
        capture("29-report-saved")
        saveReportEdit("Conflict")
        XCTAssertTrue(app.staticTexts["Report changed"].waitForExistence(timeout: 30))
        ready(reveal("Copy edits"), "Copy edits")
        capture("30-report-conflict")
        let latestAction = "Office checked the replacement filter."
        let comparison = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", latestAction)).firstMatch
        XCTAssertTrue(reveal(comparison).waitForExistence(timeout: 30))
        tap("View latest report")
        XCTAssertTrue(app.staticTexts["Service report"].waitForExistence(timeout: 30))
        XCTAssertTrue(app.staticTexts[savedCause].waitForExistence(timeout: 30))
        XCTAssertTrue(reveal(app.staticTexts[latestAction].firstMatch).waitForExistence(timeout: 30))
        tap("Back")
        XCTAssertTrue(reveal("View report").waitForExistence(timeout: 30))
        tap("Back")
        XCTAssertTrue(app.buttons["Continue diagnosis"].firstMatch.waitForExistence(timeout: 30))
        tap("Back")
        tap("New job")
        XCTAssertTrue(app.buttons["Create job"].waitForExistence(timeout: 30))
        capture("12-new")
        let fault = app.descendants(matching: .any).matching(identifier: "fault").firstMatch
        focus(fault, "Reported issue")
        fault.typeText("Check fan coil")
        expectText(fault, "Check fan coil")
        XCTAssertTrue(app.buttons["Create job"].isHittable)
        capture("48-job-keyboard")
        tap("dismiss-keyboard")
        XCTAssertTrue(app.staticTexts["Draft saved on this phone"].waitForExistence(timeout: 15))
        tap("Choose a site")
        let sites = app.buttons.matching(NSPredicate(format: "label == %@", "Grove Bakery"))
        XCTAssertTrue(sites.element(boundBy: 1).waitForExistence(timeout: 15))
        XCTAssertEqual(sites.element(boundBy: 0).value as? String, "32 Grove Street")
        XCTAssertEqual(sites.element(boundBy: 1).value as? String, "84 Willow Lane")
        capture("61-sites")
        type("siteQuery", "Willow")
        tap("Search sites")
        ready(sites.firstMatch, "Grove Bakery")
        XCTAssertEqual(sites.count, 1)
        XCTAssertEqual(sites.firstMatch.value as? String, "84 Willow Lane")
        sites.firstMatch.tap()
        let address = app.staticTexts["84 Willow Lane"].firstMatch
        XCTAssertTrue(reveal(address).waitForExistence(timeout: 10))
        ready(address, "84 Willow Lane")
        capture("62-site-picked")
        tap("Change site")
        XCTAssertTrue(sites.element(boundBy: 1).waitForExistence(timeout: 15))
        tap("Back")
        XCTAssertTrue(reveal(address).waitForExistence(timeout: 10))
        XCTAssertEqual(fault.value as? String, "Check fan coil")
        tap("Back")
        tap("Profile")
        tap("Sign out")
        XCTAssertTrue(app.staticTexts["Sign out of DuctDelta?"].waitForExistence(timeout: 15))
        ready(reveal("Saved drafts"), "Saved drafts")
        capture("50-draft-warning")
        tap("Saved drafts")
        let saved = reveal("New job")
        ready(saved, "New job")
        XCTAssertEqual(saved.value as? String, "Grove Bakery")
        capture("63-draft-label")
        let remove = "Discard draft, New job, Grove Bakery"
        let control = reveal(remove)
        ready(control, remove)
        control.tap()
        let prompt = app.alerts["Discard draft?"]
        XCTAssertTrue(prompt.waitForExistence(timeout: 10))
        XCTAssertTrue(
            prompt.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "Grove Bakery")).firstMatch.exists)
        capture("80-draft-choice")
        prompt.buttons["Go back"].tap()
        ready(saved, "New job")
        tap("Edit report")
        XCTAssertTrue(app.staticTexts["Report changed"].waitForExistence(timeout: 30))
        ready(reveal("Copy edits"), "Copy edits")
        capture("70-reopened-edit")
        tap("Back")
        XCTAssertTrue(app.staticTexts["Saved drafts"].firstMatch.waitForExistence(timeout: 30))
        ready(saved, "New job")
        saved.tap()
        XCTAssertTrue(fault.waitForExistence(timeout: 15))
        XCTAssertEqual(fault.value as? String, "Check fan coil")
        tap("Start over")
        let restart = app.alerts["Discard this draft?"]
        XCTAssertTrue(restart.waitForExistence(timeout: 10))
        XCTAssertTrue(restart.buttons["Keep draft"].isHittable)
        XCTAssertTrue(restart.buttons["Discard draft"].isHittable)
        capture("51-keep-draft")
        restart.buttons["Keep draft"].tap()
        ready(reveal("Start over"), "Start over")
        XCTAssertEqual(fault.value as? String, "Check fan coil")
        tap("Start over")
        XCTAssertTrue(restart.waitForExistence(timeout: 10))
        restart.buttons["Discard draft"].tap()
        XCTAssertTrue(app.staticTexts["Drafts stay on this phone"].waitForExistence(timeout: 15))
        tap("Back")
        tap("Back")
        tap("Day")
        tap("Choose job")
        XCTAssertTrue(app.buttons["WO-1050 · Grove Bakery"].firstMatch.waitForExistence(timeout: 10))
        capture("27-job-picker")
        tap("WO-1050 · Grove Bakery")
        tap("Manage job")
        XCTAssertTrue(app.buttons["Cancel job"].firstMatch.waitForExistence(timeout: 10))
        capture("28-job-actions")
        tap("Keep working")
        tap("Record repair")
        type("symptom", "Fan stopped")
        tap("Confirm and close")
        let correction = app.staticTexts["Enter the confirmed cause."].firstMatch
        XCTAssertTrue(correction.waitForExistence(timeout: 10))
        XCTAssertTrue(keyboardDone.waitForExistence(timeout: 10))
        let cause = app.descendants(matching: .any).matching(identifier: "root_cause").firstMatch
        checkReportCorrection("Confirmed cause", cause, correction)
        capture("71-repair-errors")
        cause.typeText("Loose wire")
        expectText(cause, "Loose wire")
        XCTAssertFalse(correction.exists)
        tap("dismiss-keyboard")
        checkFaultCodes()
        tap("Back")
        XCTAssertTrue(reveal("Resume repair draft").waitForExistence(timeout: 15))
        tap("Start diagnosis")
        XCTAssertTrue(app.staticTexts["Confirm the symptom"].waitForExistence(timeout: 30))
        capture("21-issue")
        let symptom = app.descendants(matching: .any).matching(identifier: "symptom").firstMatch
        checkReportedIssue(symptom)
        checkMicrophoneDenial(symptom)
        focus(symptom, "Confirm the symptom")
        XCTAssertTrue(app.buttons["Start diagnosis"].firstMatch.isHittable)
        capture("49-issue-keyboard")
        tap("Start diagnosis")
        try await checkLiveProgress()
        capture("22-started")
        checkStepOptions()
        tap("More actions")
        tap("Earlier repair draft")
        let summary = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "Fan stopped")).firstMatch
        XCTAssertTrue(summary.waitForExistence(timeout: 15))
        XCTAssertTrue(summary.label.contains("Loose wire"))
        XCTAssertFalse(app.buttons["Confirm and close"].firstMatch.exists)
        ready(reveal("Use earlier draft"), "Use earlier draft")
        capture("65-earlier-repair")
        tap("Use earlier draft")
        let move = app.alerts["Use earlier draft?"]
        XCTAssertTrue(move.waitForExistence(timeout: 15))
        move.buttons["Use earlier draft"].tap()
        XCTAssertTrue(symptom.waitForExistence(timeout: 20))
        XCTAssertEqual(symptom.value as? String, "Fan stopped")
        XCTAssertTrue(app.staticTexts["Freezer temperature rising"].firstMatch.waitForExistence(timeout: 15))
        capture("66-carried-symptom")
        tap("Back")
        XCTAssertTrue(app.staticTexts["Is the freezer display lit?"].waitForExistence(timeout: 30))
        tap("Back")
        XCTAssertTrue(app.buttons["Continue diagnosis"].firstMatch.waitForExistence(timeout: 30))
        endDiagnosis()
        tap("Back")
        tap("Library")
        let search = app.descendants(matching: .any).matching(identifier: "q").firstMatch
        let cover = app.buttons["Open manual"].firstMatch
        XCTAssertTrue(search.waitForExistence(timeout: 30))
        XCTAssertTrue(cover.waitForExistence(timeout: 30))
        capture("13-library")
        tap("Open manual")
        // The Library preview contains the same page text. Wait for the reader first.
        XCTAssertTrue(app.staticTexts["Manual page"].waitForExistence(timeout: 30))
        XCTAssertTrue(app.staticTexts["AR-48 operating limits"].waitForExistence(timeout: 30))
        let page = app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH[c] %@", "Page 2 ·")).firstMatch
        XCTAssertTrue(page.waitForExistence(timeout: 30))
        XCTAssertFalse(search.exists)
        capture("26-open-manual")
        tap("Back")
        XCTAssertTrue(cover.waitForExistence(timeout: 30))
        type("q", "E")
        tap("clear-q")
        XCTAssertTrue(keyboardDone.waitForExistence(timeout: 10))
        type("q", "E7")
        tap("Search")
        tap("reference-fault")
        XCTAssertTrue(
            app.staticTexts["Check the unit model before using this table."].waitForExistence(timeout: 30))
        capture("16-manual")
        tap("Previous page")
        XCTAssertTrue(app.staticTexts["Supply air specifications"].waitForExistence(timeout: 30))
        tap("Back")
        XCTAssertTrue(reveal("reference-fault").waitForExistence(timeout: 30))
        tap("Profile")
        XCTAssertTrue(
            app.buttons.containing(.staticText, identifier: "Saved drafts").firstMatch.exists
                || app.buttons["Saved drafts"].firstMatch.waitForExistence(timeout: 5))
        capture("14-profile")
        tap("Signed-in devices")
        let browser = app.buttons["Chrome on Windows"].firstMatch
        ready(browser, "Chrome on Windows")
        XCTAssertTrue((browser.value as? String)?.contains("07:01:39") == true)
        capture("37-devices")
        browser.tap()
        let selected = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "07:01:39")).firstMatch
        XCTAssertTrue(selected.waitForExistence(timeout: 15))
        tap("Keep signed in")
        tap("Chrome on Windows")
        tap("Sign it out")
        let limited = "Too many requests. Review this device before trying again."
        XCTAssertTrue(app.staticTexts[limited].firstMatch.waitForExistence(timeout: 15))
        XCTAssertTrue(app.buttons["Keep signed in"].firstMatch.isEnabled)
        capture("38-confirm-device")
        tap("Sign it out")
        XCTAssertTrue(app.staticTexts["Chrome on Windows signed out."].firstMatch.waitForExistence(timeout: 30))
        XCTAssertTrue((browser.value as? String)?.contains("07:01:09") == true)
        tap("Back")
        tap("Day")
        XCTAssertTrue(app.staticTexts["Your day"].waitForExistence(timeout: 30))
        if #available(iOS 26, *) {
            app.open(URL(string: "ductdelta-preview://profile/about")!)
        } else {
            // Older XCUITest runners can relaunch the app without the URL.
            // Ask the harness to deliver it via the simulator's Launch Services.
            XCUIDevice.shared.press(.home)
            let system = XCUIApplication(bundleIdentifier: "com.apple.springboard")
            try await fixture("/__simulator/open-about", ["opened": true])
            let prompt = system.alerts.firstMatch
            if prompt.waitForExistence(timeout: 4) {
                let named = prompt.staticTexts.matching(NSPredicate(format: "label CONTAINS[c] %@", "DuctDelta"))
                if prompt.label.contains("DuctDelta") || named.firstMatch.exists {
                    let open = prompt.buttons["Open"]
                    XCTAssertTrue(open.waitForExistence(timeout: 5))
                    open.tap()
                }
            }
            XCTAssertTrue(app.wait(for: .runningForeground, timeout: 20), "The system did not open DuctDelta")
        }
        XCTAssertTrue(app.staticTexts["App details"].waitForExistence(timeout: 30))
        XCTAssertTrue(app.staticTexts["DuctDelta"].waitForExistence(timeout: 30))
        let version = app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH %@", "iOS · ")).firstMatch
        XCTAssertTrue(version.waitForExistence(timeout: 30))
        let build = app.staticTexts.matching(NSPredicate(format: "label MATCHES %@", "Build [0-9]+")).firstMatch
        XCTAssertTrue(build.waitForExistence(timeout: 10))
        capture("25-link")
        tap("Data & privacy")
        XCTAssertTrue(app.staticTexts["Your work account"].firstMatch.waitForExistence(timeout: 10))
        capture("59-data-use")
        XCTAssertTrue(app.staticTexts["Your choices"].firstMatch.waitForExistence(timeout: 10))
        tap("Done")
        tap("Geist font license")
        let license = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "SIL Open Font License"))
            .firstMatch
        XCTAssertTrue(license.waitForExistence(timeout: 10))
        tap("Back")
        XCTAssertTrue(app.staticTexts["Your day"].waitForExistence(timeout: 30))
        checkEnlargedPhoto()
        app.terminate()
        app.launchArguments = ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryXXXL"]
        app.launch()
        XCTAssertTrue(app.staticTexts["Your day"].waitForExistence(timeout: 30))
        capture("15-large-type")
        tap("History")
        let earlier = app.buttons[previousVisitButton].firstMatch
        ready(earlier, "History")
        XCTAssertTrue(earlier.label.contains("Closed 16 Apr 2026, 09:15"))
        XCTAssertTrue(earlier.label.contains("A1452"))
        capture("60-history")
        earlier.tap()
        XCTAssertTrue(app.staticTexts["Service report"].firstMatch.waitForExistence(timeout: 30))
        tap("Back")
        XCTAssertTrue(earlier.waitForExistence(timeout: 30))
        tap("Back")
        XCTAssertTrue(app.staticTexts["Your day"].waitForExistence(timeout: 30))
        try await checkSafetyStop()
        try await checkLeadReply()
    }
}
