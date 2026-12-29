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

    @MainActor func testUnconfirmedSendSurvivesRestartWithoutChangingTheWireRequest() async throws {
        let api = ServiceStub()
        let work = try api.restore()
        let first = event("visit", "note", ["text": "Changed filter"])
        let later = event("visit", "note", ["text": "Checked fan"])
        try work.enqueue([first, later])
        XCTAssertFalse(work.queue[0].flag("awaiting_confirmation"))
        api.request = { _, body in
            let pending = try api.restore()
            XCTAssertTrue(pending.queue.allSatisfy { $0.flag("awaiting_confirmation") })
            let mutations = try XCTUnwrap(body?.rows("mutations"))
            XCTAssertEqual(mutations.map(\.id), [first.id, later.id])
            XCTAssertTrue(mutations.allSatisfy { $0["awaiting_confirmation"] == nil })
            throw URLError(.networkConnectionLost)
        }
        do {
            try await work.sync()
            XCTFail()
        } catch {}
        let again = try api.restore()
        XCTAssertTrue(again.queue.allSatisfy { $0.flag("awaiting_confirmation") })
        api.request = { _, body in
            let mutations = try XCTUnwrap(body?.rows("mutations"))
            XCTAssertEqual(mutations.map(\.id), [first.id, later.id])
            XCTAssertTrue(mutations.allSatisfy { $0["awaiting_confirmation"] == nil })
            return ["results": [["id": first.id, "status": 409], ["id": later.id, "status": 424]] as [Record]]
        }
        try await again.sync()
        let saved = try api.restore()
        XCTAssertEqual(saved.queue.map(\.id), [first.id, later.id])
        XCTAssertEqual(saved.queue.first?.int("status"), 409)
        XCTAssertFalse(saved.queue.contains { $0.flag("awaiting_confirmation") })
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
