import XCTest

@testable import FieldKit

final class JobReceiptTests: XCTestCase {
    func testJobActionsRequireTheirOwnStatusAndVersion() {
        let cancel = change("job", "/jobs/job/cancel", [:], version: 3)
        let reopen = change("job", "/jobs/job/reopen", ["reason": "Rattle persists"], version: 3)
        let edits: Record = ["asset_id": "unit", "assigned_to": "tech", "reported_fault": "Rattle"]
        let patch = change("job", "/jobs/job", edits, method: "PATCH", version: 3)
        let receipt = edits.adding(["id": "job", "version": 4])
        for (row, allowed) in [
            (cancel, ["cancelled"]), (reopen, ["in_progress"]), (patch, ["open", "in_progress"]),
        ] {
            for status in ["open", "in_progress", "closed", "cancelled"] {
                let body = receipt.adding(["status": status])
                XCTAssertEqual(validReceipt(row, body), allowed.contains(status))
                for version in [2, 3, 5] { XCTAssertFalse(validReceipt(row, body.adding(["version": version]))) }
                XCTAssertFalse(validReceipt(row.adding(["if_match": "3"]), body))
            }
        }
        let open = receipt.adding(["status": "open"])
        for name in edits.keys { XCTAssertFalse(validReceipt(patch, open.adding([name: "wrong"]))) }
        XCTAssertFalse(
            validReceipt(change("job", "/jobs/job/cancel", [:]), receipt.adding(["status": "cancelled"])))
        // A retried creation can return the current job, even after later actions.
        XCTAssertTrue(validReceipt(change("job", "/jobs", ["id": "job"]), receipt.adding(["status": "closed"])))
    }

    @MainActor func testUnconfirmedCancellationKeepsCacheAndRetryKeyAcrossRestart() async throws {
        let api = ServiceStub()
        let work = try api.restore()
        let open: Record = ["id": "job", "version": 3, "status": "open", "assigned_to": "tech"]
        let row = change("job", "/jobs/job/cancel", [:], version: 3)
        try work.store("/jobs/job", open)
        try work.enqueue([row])
        var reply = open.adding(["version": 4])
        api.request = { _, body in
            XCTAssertEqual(body?.rows("mutations").first?.str("idempotency_key"), row.id)
            return ["results": [["id": row.id, "status": 200, "body": reply] as Record]]
        }
        try await work.sync()
        let restored = try api.restore()
        XCTAssertEqual(restored.queue.map(\.id), [row.id])
        XCTAssertEqual(try restored.cached("/jobs/job").int("version"), 3)
        reply["status"] = "cancelled"
        try await restored.sync()
        XCTAssertTrue(restored.queue.isEmpty)
        XCTAssertEqual(try restored.cached("/jobs/job").str("status"), "cancelled")
    }

    func testOnlyAnOmittedConclusionTargetCanUseTheServerResolution() {
        let decision: Record = ["event_id": "decision", "decision": "reject", "reason": "Already checked"]
        let payload: Record = ["v": 1, "card_seq": 2, "reason": "Already checked"]
        func matches(_ sent: Record, _ returned: Record) -> Bool {
            let row = change("visit", "/sessions/visit/conclusion", sent)
            let event: Record = [
                "id": "decision", "kind": "conclusion_rejected", "actor": "tech", "seq": 5, "payload": returned,
            ]
            return validReceipt(
                row, ["session": ["id": "visit", "status": "active", "job_id": "job"], "event": event])
        }
        XCTAssertTrue(matches(decision, payload))
        XCTAssertTrue(matches(decision.adding(["card_seq": 2]), payload))
        XCTAssertFalse(matches(decision.adding(["card_seq": 3]), payload))
        XCTAssertFalse(matches(decision.adding(["card_seq": "2"]), payload))
        XCTAssertFalse(matches(decision.adding(["decision": "other"]), payload))
        XCTAssertFalse(matches(decision, payload.adding(["reason": "Other"])))
        XCTAssertFalse(matches(decision, payload.adding(["v": 2])))
        XCTAssertFalse(matches(decision, ["v": 1, "reason": "Already checked"]))
        for seq in [0, 1, 5, 6] { XCTAssertFalse(matches(decision, payload.adding(["card_seq": seq]))) }
    }

    @MainActor func testLegacyAcceptanceDoesNotSupplyACauseWithoutTheReviewedCard() async throws {
        let work = try ServiceStub().restore()
        let row = change("visit", "/sessions/visit/conclusion", ["event_id": "decision", "decision": "accept"])
        let summary: Record = ["id": "visit", "job_id": "job", "status": "concluded"]
        let event: Record = [
            "id": "decision", "kind": "conclusion_accepted", "seq": 3, "actor": "tech",
            "payload": ["v": 1, "card_seq": 2],
        ]
        XCTAssertFalse(validReceipt(row, ["session": summary, "event": event], user: "tech"))
        let result: Record = ["session": summary, "event": event.adding(["actor_user_id": "tech"])]
        XCTAssertFalse(validReceipt(row, result, user: "other"))
        XCTAssertTrue(validReceipt(row, result, user: "tech"))
        XCTAssertTrue(try work.rememberReceipt(row, result))
        let visit = try work.cached("/sessions/visit")
        XCTAssertEqual(visit.rows("events").first?.obj("payload").int("card_seq"), 2)
        XCTAssertNil(acceptedCause(visit))
    }
}
