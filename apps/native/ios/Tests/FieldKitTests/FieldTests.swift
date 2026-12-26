import XCTest
@testable import FieldKit

final class FieldTests: XCTestCase {
    func testRecordIDs() {
        XCTAssertNotNil(uuid7().range(of: "^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$", options: .regularExpression))
    }

    func testStopOverridesLaterAdvice() {
        let step: Record = ["seq": 2, "kind": "step_card", "payload": [
            "card": ["kind": "test", "title": "Check", "citations": [["verified": true]]],
            "validation": ["evidence_reviewed": true]
        ]]
        let stop: Record = ["seq": 1, "kind": "skip", "payload": ["reason": "unsafe"]]
        XCTAssertNotNil(currentCard(["status": "active", "events": [step]]))
        XCTAssertNil(currentCard(["status": "active", "events": [stop, step]]))
    }
}
