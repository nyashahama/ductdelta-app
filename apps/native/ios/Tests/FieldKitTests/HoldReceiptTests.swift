import XCTest

@testable import FieldKit

private final class FailingVisitStore: Storage {
    let base: TestStorage
    var failedSuffix = "\nwork"
    init(_ base: TestStorage) { self.base = base }
    func read(_ key: String) -> Data? { base.read(key) }
    func clear(_ scope: String) { base.clear(scope) }
    func write(_ key: String, _ data: Data?) throws {
        if key.hasSuffix(failedSuffix) { throw CocoaError(.fileWriteOutOfSpace) }
        base.write(key, data)
    }
}

final class HoldReceiptTests: XCTestCase {
    private let path = "/sessions/visit"
    private let note = event("visit", "note", ["text": "Fan stalled"])
    private let summary: Record = ["id": "visit", "job_id": "job", "status": "active", "step_count": 1]
    private let stop: Record = [
        "kind": "ask", "seq": 2, "step_number": 1, "for_seq": 1, "escalation": true, "technician_stopped": true,
    ]

    private func visit(proposal: Bool = false) -> Record {
        let citation: Record = ["source": "page", "id": "page", "claim": "Fan motor", "verified": true]
        var card: Record = [
            "kind": "inspect", "title": "Motor", "instruction": "Check the motor", "citations": [citation],
        ]
        if proposal {
            card["kind"] = "conclude"
            card["conclusion"] = ["cause": "Fan motor", "action": "Replace motor", "confidence": 0.8] as Record
        }
        let payload: Record = [
            "card": card, "step_number": 1, "for_seq": 1,
            "validation": ["evidence_reviewed": true, "unverified_claims": false, "escalation": false],
        ]
        let events: [Record] = [
            ["id": "issue", "seq": 1, "kind": "symptom"],
            ["id": "step", "seq": 2, "kind": "step_card", "payload": payload],
        ]
        return summary.adding(["status": proposal ? "concluded" : "active", "events": events])
    }

    private var receipt: Record {
        let saved = note.obj("body").adding(["seq": 4, "actor": "tech", "actor_user_id": "tech"])
        return [
            "id": note.id, "status": 201,
            "body": ["session": summary, "event": saved, "position": "card", "card": stop] as Record,
        ]
    }

    @MainActor func testRemoteStopOnNoteHidesCachedCheckAfterFailedRefreshAndRestart() async throws {
        let api = ServiceStub()
        let work = try api.restore()
        let cached = visit()
        let success = receipt
        try work.store(path, cached)
        try work.enqueue([note])
        XCTAssertNotNil(currentCard(work.displayVisit(cached)))
        api.request = { url, _ in
            guard url == "/sync" else { throw URLError(.notConnectedToInternet) }
            return ["results": [success]]
        }
        try await work.sync()
        for state in [work, try api.restore()] {
            XCTAssertTrue(state.queue.isEmpty)
            let saved = try await state.get(path)
            XCTAssertTrue(saved.flag("saved"))
            XCTAssertEqual(saved.rows("events").map(\.id), ["issue", "step", note.obj("body").id])
            XCTAssertNil(currentCard(state.displayVisit(saved)))
            XCTAssertNil(currentCard(state.displayVisit(cached, readOnly: true)))
            XCTAssertNotNil(currentCard(state.displayVisit(cached.adding(["id": "other"]))))
        }
        let other = try api.restore("other")
        XCTAssertNotNil(currentCard(other.displayVisit(cached)))
    }

    @MainActor func testReplayedDecisionCannotRestoreAnUnsafeCause() async throws {
        let api = ServiceStub()
        let work = try api.restore()
        let cached = visit(proposal: true)
        let row = change(
            "visit", "/sessions/visit/conclusion", ["event_id": "accepted", "decision": "accept", "card_seq": 2])
        try work.store(path, cached)
        try work.enqueue([row])
        XCTAssertEqual(acceptedCause(work.displayVisit(cached)), "Fan motor")
        let decision: Record = [
            "id": "accepted", "seq": 3, "actor": "tech", "actor_user_id": "tech",
            "kind": "conclusion_accepted", "payload": ["v": 1, "card_seq": 2],
        ]
        let body: Record = [
            "session": summary.adding(["status": "concluded"]), "event": decision, "position": "concluded",
            "card": stop,
        ]
        api.request = { _, _ in ["results": [["id": row.id, "status": 200, "body": body] as Record]] }
        try await work.sync()
        let again = try api.restore()
        XCTAssertTrue(again.queue.isEmpty)
        let held = again.displayVisit(try again.cached(path))
        XCTAssertTrue(held.rows("events").contains(where: safetyStop))
        XCTAssertNil(acceptedCause(held))
    }

    @MainActor func testStopCommitsBeforeTheVisitCacheAndSurvivesRetry() async throws {
        let api = ServiceStub()
        let initial = try api.restore()
        let success = receipt
        try initial.store(path, visit())
        try initial.enqueue([note])
        let disk = FailingVisitStore(api.storage)
        let work = Workspace(origin: api.origin, api: api, storage: disk)
        try work.restore()
        // Fail the preflight journal write first. No request (and thus
        // no safety receipt) can occur before its durable attempt marker.
        api.request = { _, _ in
            XCTFail("Unrecorded attempt")
            return [:]
        }
        do {
            try await work.sync()
            XCTFail()
        } catch is CocoaError {}
        XCTAssertFalse(work.queue[0].flag("awaiting_confirmation"))
        for suffix in ["\nwork", path] {
            disk.failedSuffix = "unused"
            api.request = { _, _ in
                disk.failedSuffix = suffix
                return ["results": [success]]
            }
            do {
                try await work.sync()
                XCTFail()
            } catch is CocoaError {}
            XCTAssertNil(currentCard(work.displayVisit(visit())))
            XCTAssertEqual(try work.cached(path).rows("events").map(\.id), ["issue", "step"])
        }
        let again = try api.restore()
        XCTAssertEqual(again.queue.map(\.id), [note.id])
        XCTAssertNil(currentCard(again.displayVisit(try again.cached(path))))
        try await again.sync()
        XCTAssertTrue(again.queue.isEmpty)
        XCTAssertNil(currentCard(again.displayVisit(try again.cached(path))))
    }

    @MainActor func testReceiptArrivingAfterLoginChangedCannotSetAHold() async throws {
        let api = ServiceStub()
        let work = try api.restore()
        let success = receipt
        try work.enqueue([note])
        api.request = { _, _ in
            try await MainActor.run {
                _ = try api.restore("other")
                try work.restore()
            }
            return ["results": [success]]
        }
        do {
            try await work.sync()
            XCTFail()
        } catch is CancellationError {}
        XCTAssertNotNil(currentCard(work.displayVisit(visit())))
        let original = try api.restore()
        XCTAssertEqual(original.queue.map(\.id), [note.id])
        XCTAssertNotNil(currentCard(original.displayVisit(visit())))
    }

    @MainActor func testOnlyUniqueMatchingReceiptsCanStopAVisit() async throws {
        let body = receipt.obj("body")
        func changed(_ fields: Record) -> [Record] { [receipt.adding(["body": body.adding(fields)])] }
        for results in [
            [receipt, receipt], changed(["session": summary.adding(["job_id": "wrong"])]),
            changed(["event": body.obj("event").adding(["actor_user_id": "other"])]),
            changed(["event": body.obj("event").adding(["id": "wrong"])]),
        ] {
            let api = ServiceStub()
            let work = try api.restore()
            try work.store(path, visit())
            try work.enqueue([note])
            api.request = { _, _ in ["results": results] }
            try await work.sync()
            let again = try api.restore()
            XCTAssertEqual(again.queue.map(\.id), [note.id])
            XCTAssertNotNil(currentCard(again.displayVisit(try again.cached(path))))
        }
    }
}
