import XCTest

@testable import FieldKit

final class FirstUnitRepairTests: XCTestCase {
    private let job = uuid7(), unit = uuid7(), site = uuid7()
    private var order: Record {
        ["id": job, "status": "open", "version": 1, "assigned_to": "tech", "reported_fault": "Drip"]
    }
    private var asset: Record {
        ["id": unit, "site_id": site, "manufacturer_text": "Test", "model_text": "A1", "serial": "S2"]
    }
    private var link: Record {
        change(job, "/jobs/" + job, ["asset_id": unit], method: "PATCH", version: 1).adding(["unit_preview": asset])
    }
    private var target: Route { Route(.repair, job, unit, 2) }

    @MainActor func testNewJobClosesOnceBehindFirstUnitAfterRestart() async throws {
        let api = ServiceStub()
        let original = try api.restore()
        try original.queueNewJob(["fault": "Drip"], id: job)
        XCTAssertNil(original.firstUnitRepairRoute(jobView(["id": job], original.queue)))
        try original.enqueue([
            change(job, "/sites", ["id": site, "name": "Depot"]), change(job, "/assets", asset), link,
        ])
        let work = try api.restore()
        let shown = jobView(["id": job], work.queue)
        XCTAssertEqual(shown.int("version"), 1)
        XCTAssertEqual(work.firstUnitRepairRoute(shown), target)
        XCTAssertNil(try api.restore("other").firstUnitRepairRoute(shown))
        let model = FieldModel(workspace: work, specs: [:])
        try await model.open(target)
        XCTAssertEqual(model.record.obj("asset").str("site_name"), "Depot")
        XCTAssertEqual(model.record.str("assigned_to"), "tech")
        model.set("root_cause", "Drain blocked")
        model.set("action", "Cleared drain")
        model.set("result", "restored")
        model.set("restored", "Water drained freely")
        try await model.closeOut()
        let reopened = try api.restore()
        let rows = sendable(reopened.queue)
        XCTAssertEqual(
            rows.map { $0.str("path") },
            ["/v1/jobs", "/v1/sites", "/v1/assets", "/v1/jobs/" + job, "/v1/jobs/" + job + "/close"])
        let close = try XCTUnwrap(rows.last)
        XCTAssertEqual(close.str("resource_id"), job)
        XCTAssertEqual(close.obj("body").str("expected_asset_id"), unit)
        XCTAssertEqual(close.obj("body").number("expected_fix_count") as? Int, 0)
        XCTAssertEqual(close.obj("body").obj("fix_record").bool("accepted_brain_conclusion"), false)
        XCTAssertNil(reopened.firstUnitRepairRoute(shown))
        XCTAssertThrowsError(
            try reopened.closeEvidence(target, shown.adding(["version": 2, "assigned_to": "tech"])))
    }

    @MainActor func testMatchingReceiptsPreserveDraftAndRecheckOwnership() async throws {
        let api = ServiceStub()
        let work = try api.restore()
        let create = change(job, "/jobs", ["id": job, "reported_fault": "Drip"])
        let patch = link
        try work.enqueue([create, patch])
        let shown = jobView(["id": job], work.queue).adding(["version": 2, "assigned_to": "tech"])
        try work.saveDraft(target.draft, fields: ["action": "Cleared drain"])
        api.request = { [self] _, _ in ["results": [["id": create.id, "status": 201, "body": order] as Record]] }
        try await work.sync()
        XCTAssertEqual(work.queue.map(\.id), [patch.id])
        XCTAssertEqual(work.firstUnitRepairRoute(jobView(order, work.queue)), target)
        XCTAssertTrue(try work.closeEvidence(target, shown).visit.isEmpty)
        try work.store("/assets/" + unit, asset)
        let linked = order.adding(["version": 2, "asset_id": unit])
        api.request = { _, _ in ["results": [["id": patch.id, "status": 200, "body": linked] as Record]] }
        try await work.sync()
        let restored = try api.restore()
        XCTAssertTrue(restored.queue.isEmpty)
        XCTAssertEqual(restored.drafts.obj(target.draft).str("action"), "Cleared drain")
        XCTAssertTrue(try restored.closeEvidence(target, shown).visit.isEmpty)
        XCTAssertThrowsError(try restored.closeEvidence(target, shown.adding(["assigned_to": "other"])))
        try restored.store(target.path, linked.adding(["assigned_to": "other"]))
        XCTAssertThrowsError(try restored.closeEvidence(target, shown))
    }

    @MainActor func testOnlyMatchingFirstSelectionOnAssignedUnitlessJob() async throws {
        let work = try ServiceStub().restore()
        try work.store(target.path, order)
        try work.enqueue([link])
        let view = jobView(order, work.queue)
        let shown = view.adding(["version": 2])
        XCTAssertEqual(work.firstUnitRepairRoute(view), target)
        XCTAssertTrue(try work.closeEvidence(target, shown).visit.isEmpty)
        XCTAssertThrowsError(try work.closeEvidence(Route(.repair, job, uuid7(), 2), shown))
        XCTAssertThrowsError(try work.closeEvidence(Route(.repair, job, unit, 1), shown))
        for change: Record in [
            ["assigned_to": "other"], ["assigned_to": NSNull()], ["tenant_id": "other"],
            ["asset_id": uuid7()], ["fix_record_id": "prior"], ["fix_record_ids": ["prior"]],
            ["fix_record_ids": [1]],
            ["session": ["id": "s", "job_id": job, "status": "active"]], ["version": 2],
        ] {
            let changed = try ServiceStub().restore()
            try changed.store(target.path, order.adding(change))
            try changed.enqueue(work.queue)
            XCTAssertNil(changed.firstUnitRepairRoute(view))
            XCTAssertThrowsError(try changed.closeEvidence(target, shown))
        }
    }

    @MainActor func testRefusedRecordsAndHiddenHistoryTakePrecedenceOverPreview() async throws {
        let base = order.adding(["version": 7])
        for path in [target.path, "/assets/" + unit, "/sites/" + site, "/fix-records/prior"] {
            let api = ServiceStub()
            let work = try api.restore()
            let row = link.adding(["if_match": "\"7\""])
            try work.store(target.path, base)
            try work.enqueue([row])
            let view = jobView(base, work.queue)
            let route = Route(.repair, job, unit, 8)
            XCTAssertEqual(work.firstUnitRepairRoute(view), route)
            if path.hasPrefix("/fix-records/") {
                try work.store(target.path, base.adding(["fix_record_id": "prior", "fix_record_ids": ["prior"]]))
            }
            api.request = { _, _ in throw ServiceError("Denied", status: 403) }
            _ = try? await work.get(path)
            XCTAssertNil(work.firstUnitRepairRoute(view))
            XCTAssertThrowsError(try work.closeEvidence(route, view.adding(["version": 8])))
        }
    }

    @MainActor func testConflictingFailedAndReplacedSetupCannotClose() async throws {
        let patch = link
        let create = change(job, "/jobs", ["id": job])
        for rows in [
            [create.adding(["body": ["id": job, "assigned_to": "other"]]), patch],
            [create, patch.adding(["error": "Refused", "status": 409])],
            [create, change(job, "/assets", asset).adding(["error": "Duplicate"]), patch],
            [create, change(job, "/assets", asset.adding(["id": uuid7()])), patch],
            [create, patch.adding(["unit_preview": ["id": uuid7()]])],
            [create, patch.adding(["body": ["asset_id": unit, "assigned_to": "other"]])],
            [create, patch.adding(["status": 409])],
            [create, patch.adding(["if_match": "1"])], [create, patch, link],
            [create, patch, change(job, "/jobs/" + job + "/cancel", [:])],
            [create, patch, change("other", "/jobs/" + job + "/close", [:])],
            [create, patch, change("visit", "/sessions", ["job_id": job])],
        ] {
            let work = try ServiceStub().restore()
            try work.enqueue(rows)
            let view = jobView(["id": job], rows)
            XCTAssertNil(work.firstUnitRepairRoute(view))
            XCTAssertThrowsError(
                try work.closeEvidence(target, view.adding(["version": 2, "assigned_to": "tech"])))
        }
        let work = try ServiceStub().restore()
        try work.store(target.path, order)
        try work.enqueue([patch])
        let shown = jobView(order, work.queue).adding(["version": 2])
        try work.discard(job)
        try work.enqueue([link])
        XCTAssertThrowsError(try work.closeEvidence(target, shown))
    }
}
