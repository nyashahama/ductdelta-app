import XCTest

@testable import FieldKit

final class RecoveryDenialTests: XCTestCase {
    @MainActor func testNewerDenialKeepsTheChangeInSyncUntilAFreshRead() async throws {
        let patch: Record = [
            "root_cause": "Fuse", "action": "Replaced", "parts_used": [Record](),
            "refrigerant": [Record](), "fault_codes": [String](),
        ]
        let report: Record = [
            "id": "fix", "job_id": "job", "asset_id": "unit", "version": 2, "confirmed_by": "tech",
            "editable_until": "2099-01-01T00:00:00Z",
        ]
        let visit: Record = ["id": "visit", "job_id": "job", "status": "active"]
        let job: Record = [
            "id": "job", "assigned_to": "tech", "status": "open", "version": 3,
            "asset_id": "unit", "asset": ["id": "unit"], "session": visit,
        ]
        let repair = change(
            "visit", "/sessions/visit/close",
            ["fix_record": patch.adding(["id": "fix", "accepted_brain_conclusion": false])])
        let edit = try editChange(report, patch)
        for (change, denied, source) in [(edit, "/fix-records/fix", report), (repair, "/sessions/visit", visit)] {
            let api = ServiceStub()
            let work = try api.restore()
            let row = change.adding(["status": 422, "error": "Review"])
            try work.enqueue([row])
            try work.store(denied, source)
            var denying = false
            api.request = { path, _ in
                if denying {
                    XCTAssertEqual(path, denied)
                    throw ServiceError("Denied", status: 403)
                }
                // A session can be denied after it was read, while the job is loading.
                if path == "/sessions/visit" { return visit }
                denying = true
                do {
                    _ = try await work.get(denied)
                    XCTFail("Expected a denial")
                } catch let error as ServiceError { XCTAssertEqual(error.status, 403) }
                return path == "/jobs/job" ? job : report
            }
            do {
                _ = try await work.recoverChange(row, generation: work.epoch)
                XCTFail("Recovered after denial")
            } catch let error as ServiceError { XCTAssertEqual(error.status, 409) }
            XCTAssertTrue(denying)
            XCTAssertTrue(try work.cached(denied).isEmpty)
            XCTAssertEqual(work.queue.map(\.id), [row.id])
            XCTAssertTrue(work.drafts.isEmpty)

            api.request = { path, _ in path == "/jobs/job" ? job : source }
            let route = try await work.recoverChange(row, generation: work.epoch)
            XCTAssertEqual(work.drafts.obj(route.draft).str("action"), "Replaced")
            XCTAssertTrue(work.queue.isEmpty)
            XCTAssertTrue(try work.cached(denied).isEmpty)
        }
    }
}
