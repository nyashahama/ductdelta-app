import XCTest

@testable import FieldKit

final class RepairConflictTests: XCTestCase {
    let job: Record = [
        "id": "job", "status": "in_progress", "asset_id": "unit", "asset": ["id": "unit"], "assigned_to": "tech",
        "version": 3, "fix_record_id": "first", "fix_record_ids": ["first"],
    ]
    let sent: Record = [
        "expected_asset_id": "unit", "expected_fix_count": 0,
        "fix_record": ["id": "later", "root_cause": "Pump", "action": "Changed pump"],
    ]
    let server: Record = [
        "job_id": "job", "asset_id": "unit", "status": "in_progress", "confirmed_at": "2026-05-01T15:32:00Z",
        "root_cause": "Fuse", "action": "Changed fuse", "private": "do not store",
    ]
    func receipt(_ row: Record, _ current: Record) -> Record {
        ["id": row.id, "status": 409, "problem": ["code": "conflict", "status": 409, "current": current]]
    }

    @MainActor func testKeepOnlyVerifiedDetailsThroughRestartAndDiscardJustTheUnsentReport() async throws {
        let api = ServiceStub()
        let work = try api.restore()
        try work.store("/jobs/job", job)
        let row = change("job", "/jobs/job/close", sent)
        try work.enqueue([row])
        let ack = receipt(row, server)
        api.request = { _, _ in ["results": [ack]] }
        try await work.sync()
        let copy = try api.restore()
        let saved = try XCTUnwrap(copy.queue.first)
        let comparison = try XCTUnwrap(copy.repairComparison(saved))
        XCTAssertEqual(comparison.action, "Changed fuse")
        XCTAssertTrue(comparison.reopened)
        XCTAssertNil(saved.obj("confirmed_repair")["private"])
        let own = try XCTUnwrap(conflictReview(saved))
        XCTAssertTrue(own.text.contains("Changed pump"))
        XCTAssertFalse(own.text.contains("Changed fuse"))
        XCTAssertNil(wireMutation(saved)["confirmed_repair"])
        XCTAssertFalse(jobView(job, copy.queue).flag("pending"))
        XCTAssertTrue(
            jobView(job.adding(["fix_record_ids": [String](), "fix_record_id": NSNull()]), copy.queue).flag(
                "pending"))
        try copy.store("/jobs/job", job.adding(["assigned_to": "other", "version": 4]))
        XCTAssertNil(copy.repairComparison(saved))
        try copy.store("/jobs/job", job.adding(["version": 5]))
        let later = change(
            "job", "/jobs/job/close", sent.adding(["expected_fix_count": 1, "fix_record": ["id": "new"]]))
        try copy.enqueue([later])
        XCTAssertEqual(sendable(copy.queue).map(\.id), [later.id])
        try copy.discardReport(saved.id, epoch: copy.epoch)
        XCTAssertEqual(try api.restore().queue.map(\.id), [later.id])
        XCTAssertThrowsError(try copy.discardReport(later.id, epoch: copy.epoch))
    }

    func testImportedRefusalRetainsItsCheckedComparison() throws {
        let id = uuid7()
        let details = server.adding(["job_id": id])
        func encoded(_ row: Record) throws -> String {
            String(decoding: try JSONSerialization.data(withJSONObject: row), as: UTF8.self)
        }
        let item: Record = [
            "id": uuid7(), "resource_id": id, "method": "POST", "path": "/v1/jobs/" + id + "/close",
            "body_json": try encoded(sent), "server_current": try encoded(details),
            "status": "needs_attention", "last_status_code": "409",
        ]
        let stored = try XCTUnwrap(EarlierWork([item], []).changes.first)
        XCTAssertEqual(repairConflict(stored)?.action, "Changed fuse")
        XCTAssertNil(stored["server_current"])
        XCTAssertNil(stored.obj("confirmed_repair")["private"])
    }

    func testNoMatchForWrongUnitJobSessionTimeOrUnknownStatus() throws {
        let row = change("job", "/jobs/job/close", sent)
        let closed = server.adding(["status": "closed"])
        XCTAssertFalse(try XCTUnwrap(repairConflict(reconcile([row], [receipt(row, closed)])[0])).reopened)
        let broken: [Record] = [
            ["job_id": "elsewhere"], ["asset_id": "other"], ["status": "open"], ["root_cause": ""],
            ["action": "bad\0text"], ["confirmed_at": "not a date"],
        ]
        for extra in broken {
            let refused = reconcile([row], [receipt(row, server.adding(extra))])[0]
            XCTAssertNil(repairConflict(refused))
            XCTAssertNil(refused["confirmed_repair"])
        }
        let guided = change("job", "/sessions/job/close", sent)
        XCTAssertNil(repairConflict(reconcile([guided], [receipt(guided, server)])[0]))
    }
}
