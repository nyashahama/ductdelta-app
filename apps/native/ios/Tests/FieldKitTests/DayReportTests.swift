import XCTest

@testable import FieldKit

final class DayReportTests: XCTestCase {
    private let now = timestamp("2026-11-01T10:00:00Z")!
    private let job: Record = [
        "id": "job", "version": 3, "assigned_to": "tech", "status": "closed",
        "asset_id": "unit", "asset": ["id": "unit", "site_name": "Grove"], "external_ref": "WO-5",
        "closed_at": "2026-11-01T01:10:00-08:00", "fix_record_id": "last", "fix_record_ids": ["last", "first"],
    ]
    private func day(_ jobs: Record...) -> Record { ["items": jobs] }

    @MainActor func testLatestClosureUsesCompanyMidnightAndTheActiveVisitWins() async throws {
        let api = ServiceStub()
        let work = try api.restore()
        try api.storage.save(
            "credentials", work.profile.adding(["tenant": ["id": "team", "time_zone": "America/Los_Angeles"]]))
        try work.restore()
        let earlier = job.adding([
            "id": "earlier", "closed_at": "2026-11-01T01:50:00-07:00",
            "fix_record_id": "old", "fix_record_ids": ["old"],
        ])
        let list = day(earlier, job)
        try work.store(dayPath, list)
        let result = try XCTUnwrap(work.dayReport(list, now: timestamp("2026-11-02T07:59:59Z")!))
        XCTAssertEqual(result.title, "WO-5 · Grove")
        XCTAssertEqual(result.link, work.reportOptions("job")?.current)
        XCTAssertEqual(result.link.number, 2)
        XCTAssertNil(work.dayReport(list, now: timestamp("2026-11-02T08:00:00Z")!))
        let active = job.adding([
            "id": "open", "status": "in_progress",
            "session": ["id": "visit", "job_id": "open", "status": "active"],
        ])
        XCTAssertNil(work.dayReport(day(active, job), now: now))
    }

    @MainActor func testConflictingPagesQueueAndNewAssignmentCannotReviveTheReport() async throws {
        let work = try ServiceStub().restore()
        let list = day(job)
        try work.store(dayPath, list)
        for change: Record in [
            ["assigned_to": "other"], ["tenant_id": "other"], ["pending": true], ["refused": true],
            ["fix_record_ids": ["first", "last"]], ["status": "in_progress", "version": 4],
        ] {
            XCTAssertNil(work.dayReport(day(job, job.adding(change)), now: now))
        }
        try work.enqueue([change("unrelated", "/jobs/unrelated/reopen", [:])])
        XCTAssertEqual(work.dayReport(list, now: now)?.link.id, "last")
        for row in [
            change("job", "/jobs/job/reopen", [:]), change("last", "/fix-records/last", [:], method: "PATCH"),
        ] {
            try work.enqueue([row])
            XCTAssertNil(work.dayReport(list, now: now))
            try work.discard(row.str("resource_id"))
        }
        try work.store("/jobs/job", job.adding(["version": 4, "assigned_to": "other"]))
        XCTAssertNil(work.dayReport(list, now: now))
    }

    @MainActor func testOnlyMatchingSavedCurrentReportIsAvailableOfflineAndRefusalWins() async throws {
        let api = ServiceStub()
        let work = try api.restore()
        let list = day(job)
        try work.store(dayPath, list)
        XCTAssertNil(work.dayReport(list.adding(["saved": true]), now: now))
        _ = try await work.get(dayPath)
        let report: Record = ["id": "last", "job_id": "job", "asset_id": "unit", "current_for_job": true]
        for change: Record in [["asset_id": "other"], ["tenant_id": "other"], ["current_for_job": false]] {
            try work.store("/fix-records/last", report.adding(change))
            XCTAssertNil(work.dayReport(list, now: now))
        }
        try work.store("/fix-records/last", report)
        XCTAssertEqual(work.dayReport(list, now: now)?.link.id, "last")
        api.request = { _, _ in throw ServiceError("Denied", status: 403) }
        do {
            _ = try await work.get(dayPath)
            XCTFail()
        } catch {}
        XCTAssertNotNil(work.reportOptions("job")?.current)
        XCTAssertNil(work.dayReport(list, now: now))
    }
}
