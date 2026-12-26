import XCTest

@testable import FieldKit

final class CodeLayoutTests: XCTestCase {
    func testRetryMessageRespectsSingularAndKeepsUnthrottledDetails() {
        XCTAssertEqual(ServiceError("reason", status: 429, retryAfter: 1).message, "Try again in 1 second.")
        XCTAssertEqual(ServiceError("reason", status: 429, retryAfter: 2).message, "Try again in 2 seconds.")
        XCTAssertEqual(ServiceError("reason", status: 429).message, "reason")
    }

    func testAllowWelcomeWithSpaceAboveTheKeyboard() {
        XCTAssertTrue(CodeLayout(typing: false, compact: true, digits: 0, wait: 0).showWelcome)
        XCTAssertTrue(CodeLayout(typing: true, compact: false, digits: 0, wait: 0).showWelcome)
        XCTAssertFalse(CodeLayout(typing: true, compact: true, digits: 0, wait: 0).showWelcome)
    }
    func testKeepTheCodeAndRecoveryInReachWithTheKeypadOpen() {
        let rejected = LoginFailure(ServiceError("Invalid", status: 401), verifying: true).message
        let short = CodeLayout(typing: true, compact: true, digits: 0, wait: 0)
        XCTAssertEqual(short.feedback(rejected), "Try the latest code.")
        XCTAssertEqual(short.feedback("Enter a valid work email."), "Invalid email.")
        XCTAssertEqual(short.feedback("No connection. Check your network and try again."), "No connection.")
        XCTAssertEqual(short.feedback("Keep this device."), "Keep this device.")
        XCTAssertFalse(short.showVerify)
        XCTAssertEqual(short.expiry, "Use within 10 min")
        let full = CodeLayout(typing: false, compact: true, digits: 1, wait: 0)
        XCTAssertTrue(full.showVerify)
        XCTAssertEqual(full.feedback(rejected), rejected)
        XCTAssertEqual(full.expiry, "Enter the six digits within 10 minutes.")
        XCTAssertTrue(CodeLayout(typing: true, compact: false, digits: 6, wait: 0).showVerify)
        XCTAssertTrue(CodeLayout(typing: true, compact: true, digits: 4, wait: 30).showVerify)
    }
}
