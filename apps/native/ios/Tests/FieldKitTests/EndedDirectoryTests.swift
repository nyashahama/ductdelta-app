import XCTest

@testable import FieldKit

final class EndedDirectoryTests: XCTestCase {
    private let storage = TestStorage()
    private func open() -> ReadCache { ReadCache(storage, "cache", "tech") }
    private let job: Record = ["id": "work", "version": 2, "status": "in_progress", "assigned_to": "tech"]
    private let visit: Record = [
        "id": "prior", "job_id": "work", "status": "abandoned", "step_count": 4,
        "created_at": "2026-03-04T08:00:00Z",
    ]
    private let log: Record = [
        "id": "prior", "job_id": "work", "reason": "escalated", "ended_at": "2026-03-04T09:00:00Z",
        "safety_reported": true,
    ]
    private var ended: Record { job.adding(["session": visit, "ended_diagnoses": [log]]) }

    func testStaleJobHeaderCannotReopenAnIndexedEnd() throws {
        let cache = open()
        try cache.write("/jobs/work", ended)
        let stale: Record = ["id": "prior", "job_id": "work", "status": "active", "step_count": 1]
        let reply = job.adding(["session": stale, "version": 3])
        let saved = try cache.write("/jobs/work", reply, ticket: cache.begin())
        XCTAssertEqual(saved.obj("session").str("status"), "abandoned")
        XCTAssertEqual(saved.obj("session").str("created_at"), visit.str("created_at"))
        XCTAssertEqual(saved.obj("session").int("step_count"), 4)
        XCTAssertEqual(safetyLog(saved)?.id, "prior")
        XCTAssertEqual(try open().read("/jobs/work").rows("ended_diagnoses").count, 1)
    }

    func testDayRefreshKeepsOnlyMatchingEndMetadataAcrossUnitChange() throws {
        let cache = open()
        try cache.write("/jobs/work", ended)
        let live: Record = ["id": "live", "job_id": "work", "status": "active", "step_count": 1]
        let sparse: Record = ["id": "prior", "job_id": "work", "safety_reported": false]
        let other: Record = ["id": "other", "job_id": "work"]
        let details: Record = [
            "asset": ["id": "replacement"], "session": live, "ended_diagnoses": [sparse, other],
        ]
        let current = job.adding(["version": 3, "asset_id": "replacement", "details": details])
        try cache.write(dayPath, ["items": [current]], ticket: cache.begin())
        let saved = try XCTUnwrap(open().read(dayPath).rows("items").first)
        XCTAssertEqual(saved.obj("session").id, "live")
        XCTAssertEqual(saved.obj("session").int("step_count"), 1)
        XCTAssertFalse(saved.rows("ended_diagnoses").last?.flag("safety_reported") == true)
        let prior = try XCTUnwrap(safetyLog(saved))
        XCTAssertEqual(prior.id, "prior")
        XCTAssertEqual(prior.str("reason"), log.str("reason"))
        XCTAssertEqual(prior.str("ended_at"), log.str("ended_at"))
    }

    func testDeniedOrOmittedVisitLeavesOnlyTheWarning() throws {
        for denied in [true, false] {
            let cache = ReadCache(TestStorage(), "cache", "tech")
            let page: Record = ["items": [ended]]
            try cache.write(dayPath, page)
            if denied { try cache.invalidate("/sessions/prior", cache.begin()) }
            let refreshed = try cache.write("/jobs/work", denied ? ended : job, ticket: cache.begin())
            let restored = try XCTUnwrap(cache.restored(dayPath, page).rows("items").first)
            for value in [refreshed, restored, try cache.read("/jobs/work")] {
                XCTAssertTrue(value.obj("session").isEmpty)
                XCTAssertTrue(value.rows("ended_diagnoses").isEmpty)
                XCTAssertNil(safetyLog(value))
                XCTAssertTrue(value.flag("_safety_reported"))
            }
            try cache.invalidate("/jobs/work", cache.begin())
            XCTAssertTrue(try cache.read("/jobs/work").isEmpty)
            let fresh = try cache.write("/jobs/work", job, ticket: cache.begin())
            XCTAssertFalse(fresh.flag("_safety_reported"))
        }
    }

    func testSparseLogKeepsOriginalEquipmentAndStartOnlyForMatchingVisit() throws {
        let old = visit.adding(["equipment_at_start": ["id": "old", "serial": "A-7"]])
        let stale: Record = ["id": "prior", "job_id": "work", "status": "active"]
        let saved = try mergeVisit(old, stale)
        XCTAssertEqual(saved.obj("equipment_at_start").str("serial"), "A-7")
        XCTAssertEqual(saved.str("created_at"), visit.str("created_at"))
        let detail = stale.adding(["equipment_at_start": ["id": "old", "model_text": "C14"]])
        XCTAssertEqual(try mergeVisit(saved, detail).obj("equipment_at_start").equipment, "C14 · A-7")
        let wrong = stale.adding(["equipment_at_start": ["id": "replacement", "serial": "B-2"]])
        XCTAssertEqual(try mergeVisit(saved, wrong).obj("equipment_at_start").str("serial"), "A-7")
        XCTAssertThrowsError(try mergeVisit(old, stale.adding(["id": "other"])))
    }
}
