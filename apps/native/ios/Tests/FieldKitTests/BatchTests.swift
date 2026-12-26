import XCTest

@testable import FieldKit

final class BatchTests: XCTestCase {
    func testSetupAndObservationsStayTogetherAtTheBatchBoundary() {
        let notes = (0..<24).map { _ in event("a", "note", ["text": "Before"]) }
        let setup = ["sites", "assets", "jobs"].map { change("job", "/" + $0, [:]) }
        XCTAssertEqual(sendable(notes + setup).count, 24)
        XCTAssertEqual(sendable(Array(notes.prefix(22)) + setup).count, 25)
        let group = event("s", "reading", ["for_card_seq": 3])
        let other = event("s", "answer", ["for_card_seq": 4])
        let photo = event("s", "photo", ["for_card_seq": 3])
        XCTAssertEqual(sendable(notes + [group, other, photo]).map(\.id), notes.map(\.id))
        XCTAssertEqual(sendable(notes + [group, other]).count, 25)
        XCTAssertEqual(sendable(Array(repeating: group, count: 26)).count, 25)
    }

    func testOverlappingGroupsMoveBoundaryBackInOrder() {
        let notes = (0..<22).map { _ in event("s", "note", [:]) }
        let a = event("a", "answer", ["for_card_seq": 2])
        let b = event("b", "answer", ["for_card_seq": 2])
        XCTAssertEqual(sendable(notes + [a, b, a, b]).count, 22)
    }
}
