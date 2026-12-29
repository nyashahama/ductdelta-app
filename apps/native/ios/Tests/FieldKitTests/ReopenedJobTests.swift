import XCTest

@testable import FieldKit

final class ReopenedJobTests: XCTestCase {
    private let report: Record = [
        "id": "fix", "job_id": "job", "asset_id": "unit", "session_id": "old", "version": 1,
        "confirmed_by": "tech",
        "root_cause": "Worn contact", "action": "Replaced contact", "confirmed_at": "2026-06-01T12:00:00Z",
    ]

    @MainActor func testReplayedCloseKeepsReopenedJobAndNewVisit() async throws {
        for includeList in [true, false] {
            let api = ServiceStub()
            let work = try api.restore()
            let active: Record = ["id": "new", "job_id": "job", "status": "active"]
            var job: Record = [
                "id": "job", "asset_id": "unit", "assigned_to": "tech", "version": 4,
                "status": "in_progress", "session": active, "fix_record_id": "fix",
            ]
            if includeList { job["fix_record_ids"] = ["fix", "earlier"] }
            try work.store("/jobs/job", job)
            try work.store("/fix-records/fix", report.adding(["version": 2, "action": "Updated"]))
            let close = change("old", "/sessions/old/close", ["fix_record": ["id": "fix"]])
            try work.enqueue([close])
            api.request = { [report] _, _ in
                ["results": [["id": close.id, "status": 201, "body": report] as Record]]
            }
            try await work.sync()
            let restored = try api.restore()
            XCTAssertTrue(restored.queue.isEmpty)
            let saved = try restored.cached("/jobs/job")
            XCTAssertEqual(saved.str("status"), "in_progress")
            XCTAssertEqual(saved.obj("session").id, "new")
            XCTAssertEqual(saved.obj("session").str("status"), "active")
            XCTAssertEqual(saved.strings("fix_record_ids"), job.strings("fix_record_ids"))
            XCTAssertTrue(try restored.cached(historyPath).rows("items").isEmpty)
            XCTAssertEqual(try restored.cached("/fix-records/fix").str("action"), "Updated")
        }
    }

    @MainActor func testMismatchedVisitDoesNotPublishReportBeforeRetry() async throws {
        let api = ServiceStub()
        let work = try api.restore()
        try work.store("/sessions/old", ["id": "old", "job_id": "job", "status": "active"])
        let close = change("old", "/sessions/old/close", ["fix_record": ["id": "fix"]])
        try work.enqueue([close])
        var reply = report.adding(["job_id": "different"])
        api.request = { _, _ in ["results": [["id": close.id, "status": 201, "body": reply] as Record]] }
        try await work.sync()
        XCTAssertEqual(work.queue.first?.id, close.id)
        XCTAssertTrue(try work.cached("/fix-records/fix").isEmpty)
        XCTAssertEqual(try work.cached("/sessions/old").str("status"), "active")
        reply = report
        try await work.sync()
        XCTAssertTrue(work.queue.isEmpty)
        XCTAssertEqual(try work.cached("/fix-records/fix").str("job_id"), "job")
        XCTAssertEqual(try work.cached("/sessions/old").str("status"), "closed")
    }

    func testManualCloseCannotAcknowledgeGuidedRepair() {
        let close = change("job", "/jobs/job/close", ["expected_asset_id": "unit", "fix_record": ["id": "fix"]])
        XCTAssertFalse(validReceipt(close, report))
        XCTAssertTrue(validReceipt(close, report.adding(["session_id": NSNull()])))
    }
}
