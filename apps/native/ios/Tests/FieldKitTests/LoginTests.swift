import XCTest

@testable import FieldKit

final class LoginTests: XCTestCase {
    func testSeparateVerificationAndRequestWaitsSurviveEditingEmail() {
        var waits = LoginLimits()
        waits.pause("Tech@Example.test", verifying: false, seconds: 30, now: 100)
        waits.pause("tech@example.test", verifying: true, seconds: 60, now: 110)
        waits.pause("second@example.test", verifying: false, seconds: 40, now: 120)
        XCTAssertEqual(waits.remaining("tech@example.test", verifying: false, now: 124), 6)
        XCTAssertEqual(waits.remaining("tech@example.test", verifying: true, now: 124), 46)
        XCTAssertEqual(waits.remaining("second@example.test", verifying: true, now: 124), 0)
        XCTAssertEqual(waits.remaining("Tech@example.test", verifying: false, now: 170), 0)
        XCTAssertEqual(waits.remaining("tech@example.test", verifying: true, now: 170), 0)
        XCTAssertEqual(loginCode("12 34-56"), "123456")
        XCTAssertEqual(loginCode("A12345"), "12345")
        XCTAssertEqual(loginCode("１２３４５６"), "")
    }
}
