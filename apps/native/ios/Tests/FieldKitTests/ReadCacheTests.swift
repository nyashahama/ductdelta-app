import XCTest

@testable import FieldKit

final class ReadCacheTests: XCTestCase {
    let asset: Record = [
        "id": "unit", "site_id": "north", "version": 2, "site_version": 4, "site_name": "Shop",
        "site_address": "1 Main",
        "manufacturer_text": "Aero", "model_text": "C14", "serial": "alpha",
    ]
    let job: Record = [
        "id": "work", "assigned_to": "tech", "version": 2, "asset_id": "unit", "status": "in_progress",
        "reported_fault": "Bad noise",
    ]
    let session: Record = ["id": "visit", "job_id": "work", "status": "active"]
    var details: Record {
        ["session": session, "asset": asset, "fix_record_ids": ["report"], "fix_record_id": "report"]
    }
    var day: Record { ["items": [job.adding(["details": details])], "next_cursor": "more"] }

    @MainActor func testRememberHigherCheckCountOnlyForMatchingSession() async throws {
        let w = try ServiceStub().restore()
        try w.store("/sessions/visit", session.adding(["step_count": 1]))
        try w.store("/jobs/work", job.adding(["session": session.adding(["step_count": 3])]))
        try w.store("/jobs/work", job.adding(["session": session.adding(["step_count": 2])]))
        XCTAssertEqual(try w.cached("/sessions/visit").int("step_count"), 3)
        try w.store("/sessions/visit", session.adding(["step_count": 4]))
        try w.store("/sessions/visit", session)
        XCTAssertEqual(try w.cached("/sessions/visit").int("step_count"), 4)
        try w.store("/sessions/another", session.adding(["id": "another", "step_count": 1]))
        XCTAssertEqual(try w.cached("/sessions/another").int("step_count"), 1)
    }

    @MainActor func testContradictorySiteLabelsCannotOverwriteAnotherJob() async throws {
        let service = ServiceStub()
        let w = try service.restore()
        try w.store(dayPath, day)
        let changed = asset.adding(["id": "other", "site_name": "Another customer"])
        let conflicting = job.adding(["id": "j2", "asset_id": "other", "details": ["asset": changed]])
        let entries = day.rows("items") + [conflicting]
        XCTAssertThrowsError(try w.store(dayPath, ["items": entries]))
        XCTAssertEqual(try w.cached(dayPath).rows("items").count, 1)
        XCTAssertEqual(try w.cached("/jobs/work").obj("asset").str("site_name"), "Shop")
    }

    @MainActor func testRefusedWorkErasesItsChildrenAcrossRestartButLeavesDraftAndOtherWork() async throws {
        let service = ServiceStub()
        let w = try service.restore()
        service.request = { [self] _, _ in day }
        _ = try await w.get(dayPath)
        try w.store("/sessions/visit", session)
        try w.store("/sessions/other", ["id": "other", "job_id": "other"])
        try w.store("/fix-records/report", ["id": "report", "job_id": "work"])
        try w.store("/fix-records/earlier", ["id": "earlier", "job_id": "work"])
        try w.saveDraft("mine", fields: ["issue": "Saved"])
        service.request = { _, _ in throw ServiceError("Removed", status: 410) }
        do {
            _ = try await w.get("/jobs/work")
            XCTFail()
        } catch {}
        let again = try service.restore()
        for path in ["/jobs/work", "/sessions/visit", "/fix-records/report", "/fix-records/earlier"] {
            XCTAssertTrue(try again.cached(path).isEmpty, path)
        }
        XCTAssertEqual(try again.cached("/sessions/other").id, "other")
        XCTAssertTrue(try again.cached(dayPath).rows("items").isEmpty)
        XCTAssertEqual(again.drafts.obj("mine").str("issue"), "Saved")
    }

    @MainActor func testListsCannotRollBackAssignmentsUnitsOrReports() async throws {
        let service = ServiceStub()
        let w = try service.restore()
        service.request = { [self] _, _ in day }
        _ = try await w.get(dayPath)
        try w.store("/jobs/work", job.adding(details).adding(["assigned_to": "other", "version": 4]))
        let stale = try await w.get(dayPath)
        XCTAssertTrue(stale.rows("items").isEmpty)
        XCTAssertTrue(try w.cached(dayPath).rows("items").isEmpty)
        XCTAssertEqual(try w.cached(dayPath).str("next_cursor"), "more")
        try w.store("/fix-records/report", ["id": "report", "job_id": "work", "version": 4])
        service.request = { _, _ in ["id": "report", "job_id": "work", "version": 2] }
        let latest = try await w.get("/fix-records/report")
        XCTAssertEqual(latest.int("version"), 4)
        service.request = { _, _ in ["id": "wrong", "job_id": "work", "version": 6] }
        do {
            _ = try await w.get("/fix-records/report")
            XCTFail()
        } catch {}
        XCTAssertEqual(try w.cached("/fix-records/report").id, "report")
    }

    @MainActor func testSearchDoesNotPersistTermsAndUsesCurrentSavedDetailsWithoutService() async throws {
        let service = ServiceStub()
        let w = try service.restore()
        service.request = { [self] _, _ in day }
        _ = try await w.get(query("/jobs", [("assigned", "me"), ("q", "private query"), ("include", "details")]))
        XCTAssertFalse(
            service.storage.records.contains {
                $0.key.contains("private") || String(decoding: $0.value, as: UTF8.self).contains("private query")
            })
        service.request = { _, _ in throw URLError(.notConnectedToInternet) }
        let again = try service.restore()
        let result = try await again.get(
            query("/jobs", [("assigned", "me"), ("q", "Aero C14"), ("include", "details")]))
        XCTAssertEqual(result.rows("items").map(\.id), ["work"])
        let units = try await again.get(query("/assets", [("q", "Main")]))
        XCTAssertEqual(units.rows("items").map(\.id), ["unit"])
        let sites = try await again.get(query("/sites", [("q", "Shop")]))
        XCTAssertEqual(sites.rows("items").map(\.id), ["north"])
        service.request = { _, _ in throw ServiceError("Removed", status: 404) }
        do {
            _ = try await again.get("/assets/unit")
            XCTFail()
        } catch {}
        service.request = { _, _ in throw URLError(.notConnectedToInternet) }
        do {
            _ = try await again.get("/assets/unit")
            XCTFail()
        } catch {}
        let hidden = try await again.get(query("/assets", [("q", "Shop")]))
        XCTAssertTrue(hidden.rows("items").isEmpty)
    }

    @MainActor func testLateResponsesCannotReinstateDeniedJobOrLoseAReceipt() async throws {
        let service = ServiceStub()
        let w = try service.restore()
        service.request = { [self] path, _ in
            if path == dayPath {
                do {
                    _ = try await w.get("/jobs/work")
                    XCTFail()
                } catch {}
                return day
            }
            throw ServiceError("Removed", status: 403)
        }
        _ = try? await w.get(dayPath)
        XCTAssertTrue(try w.cached("/jobs/work").isEmpty)
        service.request = { [self] _, _ in job.adding(details) }
        _ = try await w.get("/jobs/work")
        let before: Record = ["id": "sym", "seq": 1, "kind": "symptom"]
        let note: Record = ["id": "note", "seq": 2, "kind": "note"]
        service.request = { [self] _, _ in
            try w.store("/sessions/visit", session.adding(["events": [before, note]]))
            return session.adding(["events": [before]])
        }
        let saved = try await w.get("/sessions/visit")
        XCTAssertEqual(saved.rows("events").map(\.id), ["sym", "note"])
    }

    @MainActor func testReadOnlyLogCannotOfferLiveTools() async throws {
        let active = job.adding(details)
        let visitor = session.adding(["equipment_at_start": asset])
        XCTAssertTrue(visitWritable(active, visitor, "tech", []))
        XCTAssertFalse(visitWritable(active, visitor, "lead", []))
        XCTAssertFalse(visitWritable(active, visitor.adding(["id": "earlier"]), "tech", []))
        XCTAssertFalse(
            visitWritable(active, visitor.adding(["equipment_at_start": ["id": "replacement"]]), "tech", []))
        XCTAssertFalse(visitWritable(active.adding(["status": "closed"]), visitor, "tech", []))
        XCTAssertFalse(visitWritable(active, visitor, "tech", [change("visit", "/sessions/visit/abandon", [:])]))
        XCTAssertFalse(visitWritable(active, visitor, "tech", [change("visit", "/sessions/visit/close", [:])]))
        XCTAssertFalse(visitWritable(active, visitor, "tech", [change("work", "/jobs/work", [:], method: "PATCH")]))
        XCTAssertTrue(visitWritable(active, visitor, "tech", [event("visit", "note", ["text": "Draft"])]))
        let otherLog: Record = ["id": "old", "job_id": "work", "safety_reported": true]
        XCTAssertEqual(safetyLog(active.adding(["ended_diagnoses": [otherLog]]))?.id, "old")
        XCTAssertNil(safetyLog(active.adding(["ended_diagnoses": [otherLog.adding(["job_id": "other"])]])))
    }
}
