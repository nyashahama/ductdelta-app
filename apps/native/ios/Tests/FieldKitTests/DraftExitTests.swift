import XCTest

@testable import FieldKit

final class DraftStorageStub: Storage {
    let base: TestStorage
    var full = true
    init(_ storage: TestStorage) { base = storage }
    func read(_ key: String) -> Data? { base.read(key) }
    func clear(_ scope: String) { base.clear(scope) }
    func write(_ key: String, _ data: Data?) throws {
        if full && key.hasSuffix("\nwork") { throw ServiceError("Storage full") }
        base.write(key, data)
    }
}

final class DraftExitTests: XCTestCase {
    func testOnlyTheReviewedUnsavedFormCanBeLeft() {
        for page: Page in [.new, .repair, .edit, .reading, .visit] {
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
