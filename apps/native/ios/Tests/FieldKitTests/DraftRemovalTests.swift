import XCTest

@testable import FieldKit

final class DraftRemovalTests: XCTestCase {
    @MainActor func testDiscardAppliesOnlyToTheExactEditionAndSignIn() async throws {
        let work = try ServiceStub().restore()
        let key = Route(.reading, uuid7(), uuid7(), 2).draft
        let next = Route(.reading, uuid7(), uuid7(), 4).draft
        let fields = ["reading": "23.", "unit": "VAC"]
        try work.saveDraft(next, fields: fields)
        try work.saveDraft(key, fields: fields)
        let edited = try XCTUnwrap(work.draftRemoval(key))
        try work.saveDraft(key, fields: ["reading": "23.0", "unit": "VAC"])
        XCTAssertThrowsError(try work.discardDraft(edited))
        let old = try XCTUnwrap(work.draftRemoval(key))
        try work.restore()
        XCTAssertThrowsError(try work.discardDraft(old))
        XCTAssertEqual(work.drafts.obj(key).str("reading"), "23.0")
        let current = try XCTUnwrap(work.draftRemoval(key))
        try work.discardDraft(current)
        XCTAssertThrowsError(try work.discardDraft(current))
        XCTAssertNil(work.drafts[key])
        XCTAssertEqual(work.drafts.obj(next).str("reading"), "23.")
        XCTAssertTrue(work.queue.isEmpty)
    }
}
