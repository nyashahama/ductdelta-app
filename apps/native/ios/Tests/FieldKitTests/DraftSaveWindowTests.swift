import XCTest

@testable import FieldKit

final class DraftSaveWindowTests: XCTestCase {
    private let start = ContinuousClock.now
    private func time(_ milliseconds: Int) -> ContinuousClock.Instant {
        start + .milliseconds(milliseconds)
    }

    func testPausesSaveTheLatestEditAndRapidInputCannotKeepPostponingTheWrite() {
        let window = DraftSaveWindow()
        XCTAssertEqual(window.edit(at: time(1000)), time(1250))
        XCTAssertEqual(window.edit(at: time(1100)), time(1350))
        XCTAssertNil(window.edit(at: time(1100)))
        for now in stride(from: 1200, through: 2700, by: 100) {
            XCTAssertEqual(window.edit(at: time(now)), time(now + 250))
        }
        XCTAssertEqual(window.edit(at: time(2800)), time(3000))
        XCTAssertNil(window.edit(at: time(2801)))
        XCTAssertNil(window.edit(at: time(3000)))
        XCTAssertNil(window.edit(at: time(3001)))
    }

    func testABusyUIMustNotCancelAnOverdueSave() {
        let window = DraftSaveWindow()
        XCTAssertEqual(window.edit(at: time(10)), time(260))
        XCTAssertNil(window.edit(at: time(261)))
    }

    func testClearingOrSavingStartsANewWindowEvenAfterAWriteFailure() {
        let window = DraftSaveWindow()
        for now in stride(from: 0, through: 1800, by: 100) {
            _ = window.edit(at: time(now))
        }
        XCTAssertNil(window.edit(at: time(1810)))
        window.reset()
        XCTAssertEqual(window.edit(at: time(1820)), time(2070))
        window.reset()
        XCTAssertEqual(window.edit(at: time(4000)), time(4250))
    }
}
