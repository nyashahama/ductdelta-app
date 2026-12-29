import XCTest

@testable import FieldKit

final class QueueReviewTests: XCTestCase {
    @MainActor func testRemovalNamesTheAssignmentAndSeparatesTheServerWarning() async throws {
        let work = try ServiceStub().restore()
        let note = event("visit", "note", ["text": "Private"]).adding(["awaiting_confirmation": true])
        let label = QueueLabel(title: "Note", assignment: "Market · S/N 17", saved: "08:35")
        try work.enqueue([note])
        let single = try XCTUnwrap(work.queueReview("visit"))
        XCTAssertEqual(single.removalContext(label), label.summary)
        XCTAssertTrue(single.consequences.contains("server may already have received"))
        try work.enqueue([event("visit", "note", ["text": "More"])])
        let group = try XCTUnwrap(work.queueReview("visit"))
        XCTAssertEqual(group.removalContext(label), label.assignment)
        XCTAssertTrue(group.consequences.contains("all 2 listed changes"))
        XCTAssertTrue(group.consequences.contains("server may already have received"))
        XCTAssertFalse(group.consequences.contains("Private"))
    }

    @MainActor func testDiscardCannotReachNewerOrAnotherAccountsChanges() async throws {
        let api = ServiceStub()
        let work = try api.restore()
        let first = event("visit", "note", ["text": "First"])
        let later = event("visit", "note", ["text": "More"])
        try work.enqueue([first])
        let old = try XCTUnwrap(work.queueReview("visit"))
        try work.enqueue([later])
        XCTAssertThrowsError(try work.discard(old))
        let current = try XCTUnwrap(work.queueReview("visit"))
        let other = try api.restore("other")
        try other.enqueue([first, later])
        XCTAssertThrowsError(try other.discard(current))
        _ = try api.restore()
        try work.restore()
        XCTAssertThrowsError(try work.discard(current))
        let fresh = try XCTUnwrap(work.queueReview("visit"))
        let separate = event("other", "note", ["text": "Other"])
        try work.enqueue([separate])
        try work.discard(fresh)
        XCTAssertEqual(work.queue.map(\.id), [separate.id])
    }

    @MainActor func testRetryReleasesOnlyTheImmediatelyHeldChanges() async throws {
        let work = try ServiceStub().restore()
        func item(_ status: Int) -> Record {
            event("visit", "note", ["text": "Check"]).adding(["error": "Check", "status": status])
        }
        let first = item(422)
        let a = item(424)
        let next = item(422)
        let b = item(424)
        try work.enqueue([first, a, next, b])
        let review = try XCTUnwrap(work.queueReview("visit"))
        XCTAssertThrowsError(try work.retry(next.id, review))
        try work.retry(first.id, review)
        XCTAssertEqual(sendable(work.queue).map(\.id), [first.id, a.id])
        XCTAssertEqual(work.queue.map { $0.int("status") }, [0, 0, 422, 424])
        XCTAssertThrowsError(try work.discard(review))
        XCTAssertThrowsError(try work.retry(first.id, review))
    }
}
