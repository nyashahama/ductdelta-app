import XCTest

@testable import FieldKit

final class ConflictRecoveryTests: XCTestCase {
    @MainActor func testMoveOnlyTheDisplayedChangeAndJournalItsDraft() async throws {
        let api = ServiceStub()
        let work = try api.restore()
        let id = uuid7()
        let row = change(id, "/jobs", ["id": id, "reported_fault": "Trip"]).adding([
            "status": 422, "error": "Check the form",
        ])
        try work.enqueue([row])
        try work.saveDraft("other", fields: ["root_cause": "Retain"])
        do {
            _ = try await work.recoverChange(row, generation: work.epoch + 1)
            XCTFail("Account changed")
        } catch {}
        let again = try api.restore()
        XCTAssertEqual(again.queue.first?.id, row.id)
        XCTAssertNil(again.drafts[Route(.new).draft])
        let target = try await again.recoverChange(row, generation: again.epoch)
        XCTAssertEqual(target, Route(.new))
        let check = try api.restore()
        XCTAssertEqual(check.savedNewWork["fault"], "Trip")
        XCTAssertEqual(check.drafts.obj("other").str("root_cause"), "Retain")
        XCTAssertTrue(check.queue.isEmpty)
        XCTAssertTrue(try api.restore("other").savedNewWork.isEmpty)
        do {
            _ = try await check.recoverChange(row, generation: check.epoch)
            XCTFail("Cannot duplicate the restored form")
        } catch {}
    }

    @MainActor func testRefusalCannotReplaceANewerDraftOrTrustAnOldOwner() async throws {
        let api = ServiceStub()
        let work = try api.restore()
        let id = uuid7()
        let row = change(id, "/jobs", ["id": id, "reported_fault": "Old"]).adding([
            "status": 422, "error": "Check the form",
        ])
        try work.enqueue([row])
        try work.saveDraft(Route(.new).draft, fields: ["fault": "New"])
        do {
            _ = try await work.recoverChange(row, generation: work.epoch)
            XCTFail("Replaced newer draft")
        } catch {}
        XCTAssertEqual(work.queue.first?.id, row.id)
        XCTAssertEqual(work.savedNewWork["fault"], "New")
        let repair = change(
            "job", "/jobs/job/close",
            [
                "expected_asset_id": "unit", "expected_fix_count": 0,
                "fix_record": [
                    "id": "record", "accepted_brain_conclusion": false, "root_cause": "Fuse", "action": "Replaced",
                    "notes": "Verification: Tested",
                    "parts_used": [Record](), "refrigerant": [Record](), "fault_codes": [String](),
                ] as Record,
            ]
        )
        .adding(["status": 422, "error": "Review"])
        try work.enqueue([repair])
        let job: Record = [
            "id": "job", "assigned_to": "tech", "status": "open", "version": 3, "asset": ["id": "unit"],
            "asset_id": "unit",
        ]
        try work.store("/jobs/job", job)
        api.request = { path, _ in
            XCTAssertEqual(path, "/jobs/job")
            return job.adding(["assigned_to": "other"])
        }
        do {
            _ = try await work.recoverChange(repair, generation: work.epoch)
            XCTFail("Reassigned work")
        } catch {}
        XCTAssertEqual(work.queue.count, 2)
        api.request = { _, _ in job }
        let route = try await work.recoverChange(repair, generation: work.epoch)
        XCTAssertEqual(route, Route(.repair, "job", "unit", 3))
        XCTAssertEqual(work.drafts.obj(route.draft).str("action"), "Replaced")
        XCTAssertNil(work.drafts.obj(route.draft)["restored"])
        XCTAssertEqual(work.drafts.obj(route.draft).str("_previousVerification"), "Tested")
        XCTAssertEqual(work.queue.count, 1)
    }
}
