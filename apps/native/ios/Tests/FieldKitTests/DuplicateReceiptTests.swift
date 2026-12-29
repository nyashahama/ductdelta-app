import XCTest

@testable import FieldKit

final class DuplicateReceiptTests: XCTestCase {
    private func accepted(_ note: Record) -> Record {
        let visit: Record = ["id": note.str("resource_id"), "job_id": "job", "status": "active"]
        let answer = note.obj("body").adding(["seq": 2, "actor": "tech", "actor_user_id": "tech"])
        return ["id": note.id, "status": 201, "body": ["session": visit, "event": answer]]
    }

    @MainActor func testDuplicateReceiptsLeaveTheOriginalNotePendingAndCacheUnchanged() async throws {
        let note = event("visit", "note", ["text": "Check fan"])
        let success = accepted(note)
        let invalid = success.adding(["body": [:] as Record])
        let refusal: Record = ["id": note.id, "status": 409]
        let pairs = [
            [success, refusal], [refusal, success], [invalid, refusal], [refusal, invalid],
            [success, invalid], [invalid, success], [invalid, invalid], [success, success], [refusal, refusal],
        ]
        for results in pairs {
            let api = ServiceStub()
            let work = try api.restore()
            let path = "/sessions/visit"
            try work.store(path, success.obj("body").obj("session"))
            let before = try work.cached(path)
            try work.enqueue([note])
            var attempts = 0
            api.request = { path, body in
                XCTAssertEqual(path, "/sync")
                XCTAssertEqual(body?.rows("mutations").map(\.id), [note.id])
                attempts += 1
                guard attempts == 1 else { throw URLError(.badServerResponse) }
                return ["results": results]
            }
            try await work.sync(interrupt: false)
            try await work.sync(interrupt: false)
            XCTAssertEqual(attempts, 1)
            let restored = try api.restore()
            for state in [work, restored] {
                XCTAssertEqual(state.queue as NSArray, [note.adding(["awaiting_confirmation": true])] as NSArray)
                XCTAssertEqual(sendable(state.queue).map(\.id), [note.id])
                XCTAssertEqual(try state.cached(path) as NSDictionary, before as NSDictionary)
            }
            api.request = { _, _ in ["results": [success]] }
            try await restored.sync(interrupt: false)
            XCTAssertTrue(restored.queue.isEmpty)
            XCTAssertEqual(try restored.cached(path).rows("events").map(\.id), [note.obj("body").id])
        }
    }

    @MainActor func testRejectedBatchWithHeldDependantsDoesNotDelayAnotherVisit() async throws {
        let api = ServiceStub()
        let work = try api.restore()
        let blocked = (1...25).map { event("visit", "note", ["text": "Reading \($0)"]) }
        let other = event("other", "note", ["text": "Check pump"])
        try work.enqueue(blocked + [other])
        let acceptedOther = accepted(other)
        var batches = [[String]]()
        api.request = { path, body in
            XCTAssertEqual(path, "/sync")
            batches.append(body?.rows("mutations").map(\.id) ?? [])
            if batches.count == 1 {
                let results: [Record] = blocked.enumerated().map { index, row in
                    ["id": row.id, "status": index == 0 ? 409 : 424]
                }
                return ["results": results]
            }
            guard batches.count == 2 else { throw URLError(.badServerResponse) }
            return ["results": [acceptedOther]]
        }
        try await work.sync(interrupt: false)
        XCTAssertEqual(batches, [blocked.map(\.id), [other.id]])
        let restored = try api.restore()
        XCTAssertEqual(restored.queue.map(\.id), blocked.map(\.id))
        XCTAssertEqual(restored.queue.first?.int("status"), 409)
        XCTAssertTrue(restored.queue.dropFirst().allSatisfy { $0["error"] == nil && $0["status"] == nil })
        XCTAssertTrue(sendable(restored.queue).isEmpty)
        XCTAssertEqual(try restored.cached("/sessions/other").rows("events").map(\.id), [other.obj("body").id])
    }
}
