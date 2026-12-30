import XCTest

@testable import FieldKit

final class DayResumeTests: XCTestCase {
    let visit: Record = ["id": "v", "job_id": "j", "status": "active"]
    var job: Record {
        [
            "id": "j", "assigned_to": "tech", "version": 2, "status": "in_progress", "asset_id": "u",
            "external_ref": "WO-5", "asset": ["id": "u", "site_name": "Grove"], "session": visit,
        ]
    }

    @MainActor func testQueuedActionCanReturnToSavedDayWithoutANetworkAttempt() async throws {
        let api = ServiceStub()
        let work = try api.restore()
        let model = FieldModel(workspace: work, specs: [:])
        try work.store(dayPath, ["items": [job]])
        api.request = { path, _ in
            XCTFail("Unexpected request to " + path)
            throw ServiceError("No service")
        }
        try await model.open(Route(.day), replace: true, cachedDay: true)
        XCTAssertTrue(model.record.flag("saved"))
        XCTAssertEqual(model.dayOrder.id, job.id)
        XCTAssertEqual(model.record.rows("items").map { $0.id }, [job.id])
    }

    @MainActor func testOverviewRequiresTheSameAccountJobUnitAndReadableVisit() async throws {
        let service = ServiceStub()
        let work = try service.restore()
        let next = try XCTUnwrap(work.dayResume(job, visit, ""))
        XCTAssertEqual(next.title, "WO-5 · Grove")
        XCTAssertEqual(next.orderReference, "WO-5")
        XCTAssertEqual(next.action.route, Route(.visit, "v", "j"))
        XCTAssertNil(work.dayResume(job, [:], ""))
        XCTAssertNil(work.dayResume(job, visit.adding(["status": "closed"]), ""))
        XCTAssertNil(work.dayResume(job, visit.adding(["equipment_at_start": ["id": "other"]]), ""))
        XCTAssertNil(work.dayResume(job, visit.adding(["job_id": "other"]), ""))
        XCTAssertNil(try service.restore("other").dayResume(job, visit, ""))
        try work.enqueue([change("v", "/sessions/v/close", [:])])
        XCTAssertNil(work.dayResume(job, visit, ""))
    }

    @MainActor func testDockUsesTheWholeOrderReferenceAndNeverSubstitutesTheSite() async throws {
        let work = try ServiceStub().restore()
        func reference(_ text: String) throws -> String? {
            let order = job.adding(["external_ref": text])
            return try XCTUnwrap(work.dayResume(order, visit, "")).orderReference
        }
        XCTAssertEqual(try reference("WO · West"), "WO · West")
        XCTAssertNil(try reference("   "))
        XCTAssertNil(try reference("WO-5\nWO-6"))
    }

    @MainActor func testGapAndSafetyStopHideAllEarlierInstructionsEvenWithARepairDraft() async throws {
        let work = try ServiceStub().restore()
        let latest = job.adding(["session": visit.adding(["step_count": 3])])
        let step = try XCTUnwrap(work.dayResume(latest, visit, ""))
        XCTAssertEqual(step.action.title, "Update visit")
        XCTAssertTrue(step.warnings.isEmpty)
        XCTAssertEqual(step.preview, "Update visit · New check available")
        let repair = Route(.repair, "j", "u", 2)
        try work.saveDraft(repair.draft, fields: ["action": "Tightened"])
        XCTAssertEqual(work.dayResume(latest, visit, "")?.action.route, repair)
        let stop: Record = ["seq": 1, "kind": "skip", "payload": ["reason": "unsafe"]]
        let held = try XCTUnwrap(work.dayResume(latest, visit.adding(["events": [stop]]), ""))
        XCTAssertEqual(held.action.title, "Review safety stop")
        XCTAssertTrue(held.stopped)
        XCTAssertTrue(held.warnings.isEmpty)
    }

    @MainActor func testOneDayObserverSharesTheSelectedVisitBetweenTabsAndLosesItOnReassignment() async throws {
        let api = ServiceStub()
        let work = try api.restore()
        let model = FieldModel(workspace: work, specs: [:])
        let job = self.job.adding(["opened_at": "2026-12-01T11:00:00Z"])
        var jobs = [job]
        var reads: [String] = []
        api.request = { path, _ in
            reads.append(path)
            if path == dayPath { return ["items": jobs] }
            if path == "/sessions/v" { return self.visit.adding(["events": [Record]()]) }
            throw ServiceError("Unexpected request " + path)
        }
        try await model.open(Route(.day))
        XCTAssertEqual(model.dayOrder.id, "j")
        try await model.watchDay()
        XCTAssertEqual(model.dayAction?.action.title, "Continue visit")
        try await model.open(Route(.profile))
        XCTAssertEqual(model.dayAction?.title, "WO-5 · Grove")
        try await model.open(Route(.library))
        XCTAssertEqual(model.dayAction?.title, "WO-5 · Grove")
        XCTAssertEqual(reads.filter { $0 == "/sessions/v" }.count, 1)
        jobs = [job.adding(["version": 3, "assigned_to": "other"])]
        try await model.open(Route(.day))
        XCTAssertTrue(model.dayOrder.isEmpty)
        XCTAssertNil(model.dayAction)
        XCTAssertFalse(reads.contains { $0.hasPrefix("/jobs/") })
    }
}
