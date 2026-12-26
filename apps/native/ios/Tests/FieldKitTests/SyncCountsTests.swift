import XCTest
@testable import FieldKit

final class SyncCountsTests:XCTestCase {
    func testWaitingAndRefusedAreDisjointAndDraftsAreSeparate() {
        let rows:[Record] = [["id":"one","error":"Denied"],["id":"two"],["id":"three","speech_after":2]]
        let counts = SyncCounts(rows,1)
        XCTAssertEqual(counts.waiting,2)
        XCTAssertEqual(counts.attention,1)
        XCTAssertEqual(counts.drafts,1)
        XCTAssertEqual(counts.status(false),"1 needs attention · 2 waiting")
        XCTAssertEqual(counts.status(true),"Offline · 1 needs attention · 2 waiting")
        XCTAssertEqual(SyncCounts([],0).status(true),"Offline · Viewing saved work")
        XCTAssertEqual(SyncCounts([["error":"Denied"]],0).waiting,0)
    }
}
