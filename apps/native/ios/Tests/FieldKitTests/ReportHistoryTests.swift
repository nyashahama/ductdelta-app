import XCTest

@testable import FieldKit

final class ReportHistoryTests: XCTestCase {
    private let profile: Record = [
        "origin": "https://field.example.test", "tenant": ["id": "team"],
        "user": ["id": "tech", "role": "tech", "active": true] as Record,
    ]
    private let job: Record = [
        "id": "job", "assigned_to": "tech", "asset_id": "unit", "asset": ["id": "unit"],
        "status": "closed", "version": 8, "fix_record_id": "last", "fix_record_ids": ["last", "middle", "first"],
    ]
    private let report: Record = [
        "id": "middle", "job_id": "job", "asset_id": "unit", "version": 2,
        "current_for_job": true, "action": "Changed filter",
    ]

    @MainActor func testSlowDetailsShowOnlyMatchingReadOnlyFacts() async throws {
        let api = ServiceStub()
        let work = try api.restore()
        let unit: Record = ["id": "unit", "site_name": "Civic Center", "model_text": "AR-48"]
        let current = job.adding(["asset": unit, "reported_fault": "Too warm"])
        try work.store("/jobs/job", current)
        try work.store("/fix-records/middle", report.adding(["root_cause": "Filter", "notes": "Private"]))
        let summary = try await work.detailPreview(Route(.job, "job"))
        XCTAssertEqual(summary?.title, "Civic Center")
        XCTAssertEqual(summary?.text, "Too warm")
        XCTAssertTrue(summary?.stamp.hasPrefix("Saved job · ") == true)
        let repair = try await work.detailPreview(Route(.report, "middle", "job"))
        XCTAssertEqual(repair?.title, "Filter")
        XCTAssertEqual(repair?.text, "Changed filter")
        for route in [Route(.report, "middle", "another"), Route(.edit, "middle"), Route(.repair, "job")] {
            let hidden = try await work.detailPreview(route)
            XCTAssertNil(hidden)
        }
        try work.store("/jobs/job", current.adding(["version": 9, "assigned_to": "someone"]))
        let changed = try await work.detailPreview(Route(.job, "job"))
        XCTAssertNil(changed)
        let moved = try await work.detailPreview(Route(.report, "middle", "job"))
        XCTAssertNil(moved)
        api.request = { _, _ in throw ServiceError("Access changed", status: 403) }
        _ = try? await work.get("/jobs/job")
        let denied = try await work.detailPreview(Route(.job, "job"))
        XCTAssertNil(denied)
    }

    @MainActor func testSlowVisitsNeverPreviewAnotherUnitOrCompany() async throws {
        let work = try ServiceStub().restore()
        let link: Record = ["id": "visit", "job_id": "job", "status": "active"]
        let unit: Record = ["id": "unit", "site_name": "New office"]
        let current = job.adding(["asset": unit, "status": "in_progress", "session": link])
        let event: Record = ["kind": "symptom", "payload": ["text": "Rattle"]]
        let visit = link.adding(["equipment_at_start": unit, "events": [event]])
        try work.store("/jobs/job", current)
        try work.store("/sessions/visit", visit)
        let route = Route(.visit, "visit", "job")
        let active = try await work.detailPreview(route)
        XCTAssertEqual(active?.title, "New office")
        XCTAssertEqual(active?.text, "Rattle")
        let old: Record = ["id": "prior", "site_name": "Original site"]
        let log = visit.adding(["equipment_at_start": old])
        XCTAssertNil(work.previewFacts(route, log))
        XCTAssertNil(work.previewFacts(route, visit.adding(["pending": true])))
        XCTAssertNil(work.previewFacts(route, visit.adding(["tenant_id": "other"])))
        XCTAssertNil(work.previewFacts(Route(.log, "visit", "other"), log))
        let history = Route(.log, "visit", "job")
        XCTAssertEqual(work.previewFacts(history, log)?.title, "Original site")
        XCTAssertNil(
            work.previewFacts(history, log.adding(["equipment_at_start": old.adding(["tenant_id": "other"])])))
        try work.store("/jobs/job", current.adding(["version": 9, "tenant_id": "other"]))
        XCTAssertNil(work.previewFacts(route, visit))
        XCTAssertNil(work.previewFacts(history, log))
    }

    @MainActor func testSavedLinksRecheckSourceOwnerUnitAndRefusals() async throws {
        let api = ServiceStub()
        let work = try api.restore()
        let current = job.adding([
            "ended_diagnoses": [
                ["id": "older", "job_id": "job", "ended_at": "2026-03-25T12:00:00Z"],
                ["id": "after", "job_id": "job", "ended_at": "2026-04-20T12:00:00Z"],
            ]
        ])
        try work.store("/jobs/job", current)
        let newer = report.adding(["id": "last", "confirmed_at": "2026-04-02T14:00:00Z"])
        try work.store("/fix-records/last", newer)
        try work.store("/fix-records/middle", report)
        let detail = try XCTUnwrap(work.reportOptions("job", newer, offline: true))
        XCTAssertEqual(detail.earlier.map(\.id), ["middle"])
        XCTAssertEqual(detail.logs.map(\.id), [])
        XCTAssertTrue(detail.needsConnection)
        let online = try XCTUnwrap(work.reportOptions("job", newer, offline: false))
        XCTAssertEqual(online.logs.map(\.id), ["older"])
        XCTAssertEqual(online.earlier.map(\.id), ["middle", "first"])
        let model = FieldModel(workspace: work, specs: [:])
        model.signedIn = true
        try await model.open(Route(.report, "middle", "job"))
        XCTAssertEqual(model.record.bool("current_for_job"), false)
        XCTAssertEqual(model.reportLinks?.source?.number, 2)
        api.request = { _, _ in throw ServiceError("Gone", status: 410) }
        do {
            _ = try await work.get("/fix-records/first")
            XCTFail()
        } catch {}
        XCTAssertNil(work.reportOptions("job", newer, offline: false))
        do {
            try await model.open(Route(.report, "last", "job"))
            XCTFail()
        } catch {}
        XCTAssertTrue(model.record.isEmpty)
    }

    func testReopeningRetiresEvenTheNewestSavedReport() throws {
        let reopened = job.adding(["status": "in_progress"])
        let history = try XCTUnwrap(reportHistory(reopened, profile))
        XCTAssertNil(history.current)
        XCTAssertEqual(history.earlier.map(\.id), ["last", "middle", "first"])
        XCTAssertEqual(history.earlier.map(\.number), [3, 2, 1])
        let saved = report.adding(["id": "last"])
        let read = try XCTUnwrap(history.earlier.first?.verified(saved, profile))
        XCTAssertEqual(read.bool("current_for_job"), false)
        XCTAssertNil(ReportHandoff(read).text(customer: true, offline: false))
        XCTAssertTrue(saved.flag("current_for_job"))
    }

    func testReclosedJobAndReportUseOriginalVisitNumbers() throws {
        let history = try XCTUnwrap(reportHistory(job, profile))
        let current = try XCTUnwrap(history.current)
        XCTAssertEqual(current.id, "last")
        XCTAssertTrue(current.current)
        XCTAssertEqual(history.earlier.map(\.label), ["Report 2 of 3", "Report 1 of 3"])
        let middle = try XCTUnwrap(reportHistory(job, profile, report))
        XCTAssertEqual(middle.source, history.earlier.first)
        XCTAssertEqual(middle.earlier.map(\.label), ["Report 1 of 3"])
        XCTAssertFalse(try XCTUnwrap(middle.source).current)
        XCTAssertTrue(try XCTUnwrap(reportHistory(job, profile, report.adding(["id": "first"]))).earlier.isEmpty)
        let saved = report.adding(["id": "last", "current_for_job": false])
        XCTAssertEqual(current.verified(saved, profile)?.bool("current_for_job"), false)
    }

    func testExplicitSingleReportAndInconsistentHistory() {
        var single = job.adding(["status": "open"])
        single.removeValue(forKey: "fix_record_ids")
        XCTAssertEqual(reportHistory(single, profile)?.earlier.map(\.id), ["last"])
        for change: Record in [
            ["fix_record_id": NSNull()], ["fix_record_id": "first"], ["fix_record_ids": NSNull()],
            ["fix_record_ids": [String]()], ["fix_record_ids": ["last", "last"]],
            ["fix_record_ids": ["last", 7] as [Any]],
            ["fix_record_ids": ["last", ""]], ["fix_record_ids": ["last", "../jobs"]], ["status": "unknown"],
        ] {
            XCTAssertNil(reportHistory(job.adding(change), profile))
        }
        let id = "aaaaaaaa-1111-7777-8888-111111111111"
        XCTAssertNil(
            reportHistory(job.adding(["fix_record_id": id, "fix_record_ids": [id, id.uppercased()]]), profile))
    }

    func testRefusalAssignmentAndOriginalRecordAreRechecked() throws {
        for path in ["/jobs/job", "/assets/unit", "/fix-records/middle", "/fix-records/first"] {
            XCTAssertNil(reportHistory(job, profile, report, [path]))
        }
        let details: Record = ["asset": ["id": "unit"], "assigned_to": "tech"]
        for change: Record in [
            ["assigned_to": "other"], ["assignee": ["id": "other"]], ["asset": ["id": "other"]],
            ["assigned_to": "other", "details": details], ["tenant_id": "other"], ["refused": true],
        ] {
            XCTAssertNil(reportHistory(job.adding(change), profile, report))
        }
        let link = try XCTUnwrap(reportHistory(job, profile, report)?.source)
        for key in ["id", "job_id", "asset_id", "tenant_id"] {
            let wrong = report.adding([key: "other"])
            XCTAssertNil(reportHistory(job, profile, wrong))
            XCTAssertNil(link.verified(wrong, profile))
        }
        XCTAssertNil(link.verified(report.adding(["id": "first"]), profile))
        XCTAssertNil(link.verified(report, profile.adding(["tenant": ["id": "other"]])))
        XCTAssertNil(link.verified(report, profile.adding(["user": profile.obj("user").adding(["id": "other"])])))
        XCTAssertNil(link.verified(report, profile.adding(["user": profile.obj("user").adding(["active": false])])))
        XCTAssertNil(link.verified(report, profile.adding(["origin": "https://other.example.test"])))
    }
}
