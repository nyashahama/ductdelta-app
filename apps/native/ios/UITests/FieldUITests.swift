import XCTest

final class FieldUITests: XCTestCase {
    let app = XCUIApplication()

    private func capture(_ name:String) {
        let image = XCTAttachment(data:XCUIScreen.main.screenshot().pngRepresentation,uniformTypeIdentifier:"public.png")
        image.name = name
        image.lifetime = .keepAlways
        add(image)
    }

    private func tap(_ label:String) {
        let button = app.buttons[label].firstMatch
        XCTAssertTrue(button.waitForExistence(timeout:12), "Missing " + label)
        if !button.isHittable { app.swipeUp() }
        let usable = XCTNSPredicateExpectation(predicate:NSPredicate { object,_ in
            guard let element = object as? XCUIElement else { return false }
            return element.exists && element.isEnabled && element.isHittable
        }, object: button)
        XCTAssertEqual(XCTWaiter.wait(for:[usable], timeout:10), .completed, "Unavailable " + label)
        button.tap()
    }

    private func type(_ field:String, _ text:String) {
        let input = app.descendants(matching:.any).matching(identifier:field).firstMatch
        XCTAssertTrue(input.waitForExistence(timeout:12))
        input.tap()
        input.typeText(text)
        if app.buttons["Done"].firstMatch.exists && app.buttons["Done"].firstMatch.isHittable { app.buttons["Done"].firstMatch.tap() }
    }

    func testFieldScreens() {
        continueAfterFailure = false
        app.launch()
        let login = app.buttons["Send code"].firstMatch.waitForExistence(timeout:20)
        capture("01-login")
        if !login { print("Initial screen",app.debugDescription) }
        XCTAssertTrue(login,"A fresh simulator must show the sign-in form")
        type("email","alex@example.test")
        tap("Send code")
        type("code","123456")
        tap("Verify & sign in")
        XCTAssertTrue(app.staticTexts["Your day"].waitForExistence(timeout:12))
        capture("02-day")
        tap("job-job")
        XCTAssertTrue(app.buttons["Continue diagnosis"].firstMatch.waitForExistence(timeout:12))
        capture("03-job")
        tap("Continue diagnosis")
        XCTAssertTrue(app.buttons["Enter reading"].firstMatch.waitForExistence(timeout:12))
        capture("04-visit")
        tap("Enter reading")
        tap("5")
        tap("4")
        XCTAssertTrue(app.buttons["Save reading"].firstMatch.isEnabled)
        capture("05-reading")
        tap("Back")
        tap("Back")
        tap("Back")
        tap("Library")
        XCTAssertTrue(app.descendants(matching:.any).matching(identifier:"q").firstMatch.waitForExistence(timeout:12))
        capture("06-library")
        tap("Profile")
        XCTAssertTrue(app.buttons.containing(.staticText,identifier:"Saved drafts").firstMatch.exists ||
                      app.buttons["Saved drafts"].firstMatch.waitForExistence(timeout:5))
        capture("07-profile")
        tap("Day")
        app.terminate()
        app.launchArguments = ["-UIPreferredContentSizeCategoryName","UICTContentSizeCategoryXXXL"]
        app.launch()
        XCTAssertTrue(app.staticTexts["Your day"].waitForExistence(timeout:12))
        capture("08-large-type")
    }
}
