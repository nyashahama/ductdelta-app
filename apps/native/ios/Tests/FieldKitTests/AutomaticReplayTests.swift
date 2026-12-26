import XCTest

@testable import FieldKit

final class AutomaticReplayTests: XCTestCase {
    @MainActor func testAutomaticTriggerWaitsButExplicitRetryReusesTheMutation() async throws {
        let api = ServiceStub()
        let work = try api.restore()
        let row = event("visit", "note", ["text": "Check fan"])
        try work.enqueue([row])
        var attempts = 0
        api.request = { path, body in
            XCTAssertEqual(path, "/sync")
            XCTAssertEqual(body?.rows("mutations").first?.id, row.id)
            attempts += 1
            return ["results": [Record]()]
        }
        try await work.sync(interrupt: false)
        XCTAssertEqual(attempts, 1)
        XCTAssertFalse(work.replayDue)
        try await work.sync(interrupt: false)
        XCTAssertEqual(attempts, 1)
        XCTAssertEqual(work.retryIn(), 0)
        try await work.sync()
        XCTAssertEqual(attempts, 2)
        XCTAssertEqual(work.queue.first?.id, row.id)
    }

    @MainActor func testRetryAfterDoesNotEndAtTheNextWholeSecond() async throws {
        let api = ServiceStub()
        let work = try api.restore()
        try work.enqueue([event("visit", "note", ["text": "Saved"])])
        api.request = { _, _ in throw ServiceError("Slow down", status: 429, retryAfter: 7) }
        let before = Int(Date().timeIntervalSince1970 * 1000)
        do {
            try await work.sync()
            XCTFail()
        } catch {}
        let scope = try XCTUnwrap(profileScope(work.origin, work.profile))
        let saved = try api.storage.record(scope + "\nwork")
        XCTAssertGreaterThanOrEqual(saved.int("retry_at_ms"), before + 7000)
        let again = try api.restore()
        api.request = { _, _ in
            XCTFail("Server wait was bypassed")
            return [:]
        }
        try await again.sync()
        XCTAssertFalse(again.replayDue)
    }
}
