import XCTest

@testable import FieldKit

final class EndedLogTests: XCTestCase {
    private let visit: Record = [
        "id": "visit", "job_id": "job", "status": "active", "created_at": "2026-09-08T08:00:00Z", "step_count": 2,
    ]
    private let row = change(
        "visit", "/sessions/visit/abandon", ["event_id": "end", "reason": "escalated", "note": "Called lead"])
    private let time = "2026-09-08T09:00:00Z"
    private var job: Record {
        [
            "id": "job", "assigned_to": "tech", "asset_id": "replacement", "version": 3, "status": "in_progress",
            "session": visit,
        ]
    }
    private var header: Record { visit.adding(["status": "abandoned", "events": NSNull()]) }
    private var receipt: Record {
        let end: Record = [
            "id": "end", "seq": 4, "actor": "tech", "actor_user_id": "tech", "kind": "abandoned",
            "created_at": time,
            "payload": ["v": 1, "reason": "escalated", "note": "Called lead"] as Record,
        ]
        return header.adding(["event": end, "equipment_at_start": ["id": "original", "serial": "OLD-7"]])
    }

    @MainActor func testSyncRetainsSafetyAndOriginalLogInOfflineWorkday() async throws {
        for source in ["hold", "event", "index"] {
            let api = ServiceStub()
            let work = try api.restore()
            var current = job
            var events: [Record] = [["id": "first", "seq": 1, "kind": "symptom"]]
            if source == "hold" {
                try work.enqueue([event("visit", "feedback", ["reason": "unsafe_suggestion", "for_card_seq": 2])])
                try work.discard("visit")
            } else if source == "event" {
                events.append(["id": "stop", "seq": 3, "kind": "skip", "payload": ["reason": "unsafe"]])
            } else {
                current["session"] = visit.adding(["status": "abandoned"])
                current["ended_diagnoses"] = [["id": "visit", "job_id": "job", "safety_reported": true] as Record]
            }
            try work.store(dayPath, ["items": [current]])
            try work.store("/sessions/visit", visit.adding(["events": events]))
            try work.enqueue([row])
            api.request = { [self] _, _ in ["results": [["id": row.id, "status": 200, "body": receipt] as Record]] }
            try await work.sync()
            let restarted = try api.restore()
            XCTAssertTrue(restarted.queue.isEmpty)
            XCTAssertEqual(try safetyLog(restarted.cached("/jobs/job"))?.id, "visit")
            XCTAssertTrue(try restarted.rememberReceipt(row, receipt))
            XCTAssertTrue(try restarted.rememberReceipt(row, header))
            let saved = try api.restore()
            let day = try XCTUnwrap(saved.cached(dayPath).rows("items").first)
            XCTAssertEqual(day.rows("ended_diagnoses").count, 1)
            let log = try XCTUnwrap(safetyLog(day))
            XCTAssertEqual(log.str("ended_at"), time)
            XCTAssertEqual(log.str("reason"), "escalated")
            XCTAssertNil(log["note"])
            XCTAssertNil(day.obj("session")["event"])
            XCTAssertEqual(day.obj("session").str("status"), "abandoned")
            XCTAssertEqual(day.str("asset_id"), "replacement")
            let stored = try saved.cached("/sessions/visit")
            XCTAssertEqual(stored.obj("equipment_at_start").str("serial"), "OLD-7")
            XCTAssertEqual(stored.rows("events").map(\.id), events.map(\.id) + ["end"])
        }
    }

    @MainActor func testLateRepliesKeepNewerSessionAndDoNotReviveAnIndexedEnd() async throws {
        let api = ServiceStub()
        let work = try api.restore()
        let live = visit.adding(["id": "live", "created_at": "2026-09-08T10:00:00Z"])
        let prior: Record = ["id": "prior", "job_id": "job", "reason": "other", "ended_at": "2026-09-08T07:00:00Z"]
        try work.store("/jobs/job", job.adding(["session": live, "ended_diagnoses": [prior]]))
        try work.store("/sessions/visit", visit)
        XCTAssertTrue(try work.rememberReceipt(row, receipt))
        for id in ["visit", "prior", "unrelated"] {
            let start = change(id, "/sessions", ["id": id, "job_id": "job", "expected_asset_id": "replacement"])
            XCTAssertTrue(try work.rememberReceipt(start, ["session": visit.adding(["id": id, "step_count": 0])]))
            XCTAssertEqual(try work.cached("/jobs/job").obj("session").id, "live")
        }
        let saved = try api.restore()
        XCTAssertEqual(try saved.cached("/jobs/job").rows("ended_diagnoses").map(\.id), ["visit", "prior"])
        XCTAssertEqual(try saved.cached("/sessions/prior").str("status"), "abandoned")
        XCTAssertEqual(try saved.cached("/sessions/visit").int("step_count"), 2)
        XCTAssertEqual(try saved.cached("/sessions/visit").obj("equipment_at_start").id, "original")
    }

    @MainActor func testVerifyEndBeforeAcknowledgingAndRespectDeniedVisit() async throws {
        let api = ServiceStub()
        let work = try api.restore()
        try work.store("/jobs/job", job)
        try work.store("/sessions/visit", visit)
        XCTAssertTrue(validReceipt(row, header, user: "tech"))
        XCTAssertFalse(validReceipt(row, visit, user: "tech"))
        XCTAssertFalse(validReceipt(row, header.adding(["event": NSNull()]), user: "tech"))
        for change: Record in [
            ["id": "wrong"], ["seq": 1], ["actor_user_id": "other"], ["kind": "note"],
            ["payload": ["v": 1, "reason": "escalated", "note": "Other"] as Record],
        ] {
            XCTAssertFalse(
                validReceipt(row, header.adding(["event": receipt.obj("event").adding(change)]), user: "tech"))
        }
        XCTAssertFalse(try work.rememberReceipt(row, receipt.adding(["job_id": "other"])))
        api.request = { _, _ in throw ServiceError("Denied", status: 403) }
        do {
            _ = try await work.get("/sessions/visit")
            XCTFail()
        } catch {}
        _ = try work.rememberReceipt(row, receipt)
        let saved = try api.restore()
        XCTAssertTrue(try saved.cached("/sessions/visit").isEmpty)
        XCTAssertTrue(try saved.cached("/jobs/job").rows("ended_diagnoses").isEmpty)
        XCTAssertTrue(try saved.cached("/jobs/job").obj("session").isEmpty)
    }
}
