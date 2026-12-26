import XCTest

@testable import FieldKit

final class DraftExitTests: XCTestCase {
    func testOnlyTheReviewedUnsavedFormCanBeLeft() {
        for page: Page in [.new, .repair, .edit, .reading] {
            let route = Route(page, "a", "b", 3)
            let fields = ["value": "3.50"]
            let prompt = DraftExit(route: route, fields: fields, epoch: 8)
            XCTAssertTrue(prompt.matches(route, fields, epoch: 8))
            XCTAssertFalse(prompt.matches(route, fields, epoch: 9))
            XCTAssertFalse(prompt.matches(Route(page, "a", "b", 4), fields, epoch: 8))
            XCTAssertFalse(prompt.matches(route, ["value": "3.51"], epoch: 8))
            XCTAssertTrue(route.canReviewFailedDraft)
        }
        XCTAssertFalse(Route(.day).canReviewFailedDraft)
        XCTAssertFalse(Route(.start).canReviewFailedDraft)
    }
}
