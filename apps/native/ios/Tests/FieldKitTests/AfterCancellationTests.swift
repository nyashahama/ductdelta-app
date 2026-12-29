import XCTest

@testable import FieldKit

final class AfterCancellationTests: XCTestCase {
    func testOnlyARejectedNonAccessCancellationLetsUnrelatedWorkProceed() {
        let row = change("j", "/jobs/j/cancel", [:], version: 3)
        let later = change("j", "/jobs/j/close", [:])
        let second = change("j", "/jobs/j/cancel", [:], version: 4)
        let rejected = row.adding(["status": 412, "error": "Changed"])
        XCTAssertEqual(sendable([rejected, later]).map(\.id), [later.id])
        XCTAssertTrue(sendable([rejected, second]).isEmpty)
        XCTAssertTrue(sendable([rejected.adding(["status": 403]), later]).isEmpty)
        XCTAssertTrue(sendable([rejected.adding(["path": "/v1/jobs/x/cancel"]), later]).isEmpty)
        XCTAssertTrue(
            sendable([change("j", "/jobs", ["id": "j"]).adding(["error": "Duplicate"]), rejected, later]).isEmpty)
    }

    @MainActor func testSingleDismissalRetainsNewerWorkAndDoesNotBypassAssignmentChecks() async throws {
        let api = ServiceStub()
        let work = try api.restore()
        let job: Record = [
            "id": "j", "asset_id": "u", "asset": ["id": "u"], "assigned_to": "tech", "status": "open", "version": 3,
        ]
        try work.store("/jobs/j", job)
        let failed = change("j", "/jobs/j/cancel", [:], version: 3).adding(["status": 412, "error": "Changed"])
        try work.enqueue([failed])
        XCTAssertFalse(try work.closeEvidence(Route(.repair, "j", "u", 3), job).refused)
        XCTAssertThrowsError(try work.closeEvidence(Route(.repair, "j", "u", 2), job))
        let later = change("j", "/jobs/j/close", [:])
        try work.enqueue([later])
        XCTAssertThrowsError(try work.dismissCancellation(later.id, "j"))
        XCTAssertThrowsError(try work.dismissCancellation(failed.id, "other"))
        try work.dismissCancellation(failed.id, "j")
        XCTAssertEqual(try api.restore().queue.map(\.id), [later.id])
    }
}
