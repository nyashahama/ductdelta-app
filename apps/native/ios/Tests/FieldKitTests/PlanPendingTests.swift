import XCTest

@testable import FieldKit

final class PlanPendingTests: XCTestCase {
    private let job: Record = [
        "id": "work", "asset_id": "unit", "version": 2, "assigned_to": "tech", "status": "in_progress",
    ]
    private let visit: Record = ["id": "visit", "job_id": "work", "status": "active"]
    private let plan: Record = [
        "job_id": "work", "owner_id": "tech", "owner_active": true, "overdue": false, "owner_name": "Alex",
        "result": "awaiting_part", "summary": "Part ordered", "next_action": "Check delivery",
        "update_by": "2099-01-01",
    ]

    @MainActor func testDraftChecksPendingChangesAgainstTheSavedVisit() async throws {
        let service = ServiceStub()
        let work = try service.restore()
        let route = Route(.plan, "work", "unit", 2)
        try work.saveDraft(route.draft, fields: ["summary": "Local edit"])
        try work.store("/jobs/work", job.adding(["session": visit]))
        let model = FieldModel(workspace: work, specs: [:])
        service.request = { [self] path, _ in
            XCTAssertEqual(path, route.path)
            return ["job": job, "pending": plan]
        }
        for row in [
            change("work", "/jobs/work", ["asset_id": "other"], method: "PATCH", version: 2),
            change("visit", "/sessions/visit/close", [:]), change("visit", "/sessions/visit/abandon", [:]),
        ] {
            try work.enqueue([row])
            try await model.open(route)
            XCTAssertTrue(model.reviewDraft)
            XCTAssertEqual(model.field("summary"), "Local edit")
            XCTAssertTrue(model.record.flag("blocked"))
            XCTAssertNil(customerPlanText(model.record, "work", "unit", model.companyDay()))
            try work.discard(row.str("resource_id"))
        }
        try work.enqueue([event("visit", "note", ["text": "Note"]), change("other", "/sessions/other/close", [:])])
        try await model.open(route)
        XCTAssertFalse(model.record.flag("blocked"))
        XCTAssertEqual(model.record.obj("pending").str("summary"), "Part ordered")
        XCTAssertNotNil(customerPlanText(model.record, "work", "unit", model.companyDay()))
    }

    @MainActor func testCopyRechecksTheVisitAndAssignment() async throws {
        let service = ServiceStub()
        let work = try service.restore()
        let model = FieldModel(workspace: work, specs: [:])
        try work.store("/jobs/work", job.adding(["session": visit.adding(["status": "concluded"])]))
        var latest = job
        service.request = { [plan] _, _ in ["job": latest, "pending": plan] }
        try await model.open(Route(.plan, "work", "unit", 2))
        let shown = model.record
        try work.enqueue([change("visit", "/sessions/visit/close", [:])])
        for assignment in ["tech", "another"] {
            latest["assigned_to"] = assignment
            model.recheckPlan(shown) { _ in
                XCTFail("Copied an unavailable plan")
                return false
            }
            while model.busy { await Task.yield() }
            XCTAssertTrue(model.record.flag("blocked"))
            try work.discard("visit")
        }
    }
}
