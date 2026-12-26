import XCTest

@testable import FieldKit

final class PlanRepairTests: XCTestCase {
    private let old = Route(.repair, "job", "unit", 2)
    private let new = Route(.repair, "job", "unit", 3)
    private let plan = Route(.plan, "job", "unit", 2)
    private let job: Record = [
        "id": "job", "asset_id": "unit", "asset": ["id": "unit", "serial": "123"],
        "assigned_to": "tech", "status": "in_progress", "version": 2, "fix_record_ids": ["first"],
        "session": ["id": "visit", "job_id": "job", "status": "active"],
    ]
    private let body: Record = [
        "result": "unable_to_verify", "summary": "Test pending", "next_action": "Return",
        "update_by": "2099-01-01", "owner_id": "lead",
    ]
    private let repair = [
        "notes": "Private note", "action": "Fitted relay", "parts": "1", "part0": "Relay", "qty0": "1",
        "result": "unverified", "unverified": "No access", "_fixCount": "1", "_evidence": "visit\nclear\n\n",
    ]

    @MainActor private func stage(_ api: ServiceStub, _ guided: Bool = true) async throws -> Workspace {
        let work = try api.restore()
        let key = uuid7()
        let source = guided ? job : job.adding(["session": NSNull(), "status": "open"])
        var form = repair
        if !guided { form["_evidence"] = "\nclear\n\n" }
        try work.store(old.path, source)
        try work.saveDraft(old.draft, fields: form)
        try work.saveDraft(plan.draft, fields: body.adding(["_key": key]))
        api.inspect = { method, retry, version in
            XCTAssertEqual(method, "POST")
            XCTAssertEqual(retry, key)
            XCTAssertEqual(version, 2)
        }
        api.request = { [self] path, request in
            XCTAssertEqual(path, plan.path)
            XCTAssertEqual(request as? [String: String], body as? [String: String])
            if guided { throw URLError(.networkConnectionLost) }
            return source.adding(["version": 3])
        }
        do {
            try await work.submitPlan(plan, body, key)
            XCTAssertFalse(guided)
            XCTAssertNil(work.drafts[plan.draft])
        } catch is URLError {
            XCTAssertTrue(guided)
            XCTAssertEqual(work.drafts.obj(plan.draft).str("_key"), key)
        }
        api.inspect = { method, _, _ in XCTAssertEqual(method, "GET") }
        return work
    }

    @MainActor func testRecordRepairAfterSavingPlanAndRestart() async throws {
        let api = ServiceStub()
        let work = try await stage(api, false)
        let current = try work.cached(old.path).adding(["version": 3])
        api.request = { [self] path, _ in
            path == plan.path ? ["job": current, "pending": body.adding(["job_id": "job"])] : current
        }
        let restored = try api.restore()
        let model = FieldModel(workspace: restored, specs: [:])
        try await model.open(Route(.job, "job"))
        try await model.open(new)
        XCTAssertTrue(model.repairReady)
        XCTAssertEqual(model.field("notes"), "Private note")
        XCTAssertEqual(model.field("result"), "unverified")
        XCTAssertEqual(model.field("part0"), "Relay")
        XCTAssertNil(restored.drafts[old.draft])
        XCTAssertTrue(restored.queue.isEmpty)
    }

    @MainActor func testLostResponseResumesFromSavedDraftOnlyWithMatchingPlan() async throws {
        let api = ServiceStub()
        _ = try await stage(api)
        let current = job.adding(["version": 3])
        var pending = body.adding(["job_id": "job", "owner_id": "other"])
        api.request = { [self] path, _ in
            if path == plan.path { return ["job": current, "pending": pending] }
            if path == old.path { return current }
            return current.obj("session").adding(["events": []])
        }
        let work = try api.restore()
        try work.store(old.path, current)
        let wrong = try await work.resumePlanRepair(old, current)
        XCTAssertNil(wrong)
        XCTAssertNil(work.drafts[new.draft])
        pending["owner_id"] = "lead"
        let other = try api.restore("other")
        XCTAssertTrue(other.drafts.isEmpty)
        let model = FieldModel(workspace: try api.restore(), specs: [:])
        try await model.open(old)
        XCTAssertEqual(model.route, new)
        XCTAssertEqual(model.fields, repair)
        XCTAssertNil(try api.restore().drafts[old.draft])
    }

    @MainActor func testCannotMoveAcrossChangedWorkOrReplaceEdits() async throws {
        let current = job.adding(["version": 3])
        for change: Record in [
            ["assigned_to": "other"], ["tenant_id": "another"], ["asset": ["id": "unit", "serial": "456"]],
            ["session": job.obj("session").adding(["id": "other"])], ["fix_record_ids": ["another"]],
            ["fix_record_id": "another"],
            ["status": "closed"], ["version": 4],
        ] {
            let api = ServiceStub()
            let work = try await stage(api)
            let latest = current.adding(change)
            api.request = { [self] _, _ in ["job": latest, "pending": body.adding(["job_id": "job"])] }
            try work.store(old.path, latest)
            _ = try await work.followUp(old.id, local: latest)
            XCTAssertNil(work.drafts[new.draft])
            XCTAssertEqual(work.drafts.obj(old.draft).str("notes"), "Private note")
        }
        let api = ServiceStub()
        let restored = try await stage(api)
        api.request = { [self] _, _ in ["job": current, "pending": body.adding(["job_id": "job"])] }
        try restored.store(old.path, current)
        try restored.saveDraft(new.draft, fields: ["notes": "New report"])
        _ = try await restored.followUp(old.id, local: current)
        XCTAssertEqual(restored.drafts.obj(new.draft).str("notes"), "New report")
        XCTAssertEqual(restored.drafts.obj(old.draft).str("action"), "Fitted relay")
        try restored.saveDraft(new.draft, fields: nil)
        try restored.saveDraft(old.draft, fields: repair)
        _ = try await restored.followUp(old.id, local: current)
        XCTAssertNil(restored.drafts[new.draft])
        XCTAssertEqual(restored.drafts[old.draft] as? [String: String], repair)
    }

    @MainActor func testPendingCloseAndConcurrentRepairEditRemainSeparate() async throws {
        let api = ServiceStub()
        let work = try await stage(api)
        let current = job.adding(["version": 3])
        try work.store(old.path, current)
        try work.enqueue([change("visit", "/sessions/visit/close", [:])])
        api.request = { [self] _, _ in ["job": current, "pending": body.adding(["job_id": "job"])] }
        _ = try await work.followUp(old.id, local: current)
        XCTAssertNil(work.drafts[new.draft])
        try work.discard("visit")
        api.request = { [self] _, _ in
            try work.saveDraft(old.draft, fields: work.drafts.obj(old.draft).adding(["notes": "Changed"]))
            return ["job": current, "pending": body.adding(["job_id": "job"])]
        }
        _ = try await work.followUp(old.id, local: current)
        XCTAssertNil(work.drafts[new.draft])
        XCTAssertEqual(work.drafts.obj(old.draft).str("notes"), "Changed")
    }
}
