import XCTest

@testable import FieldKit

final class DayTests: XCTestCase {
    private let job: Record = [
        "id": "j", "version": 2, "assigned_to": "u", "asset_id": "a", "status": "in_progress",
        "session": ["id": "v", "job_id": "j", "status": "active"],
    ]
    private let visit: Record = ["id": "v", "job_id": "j", "status": "active"]

    func testLargeReturnCardCanScrollAwayWithoutLosingTheDayAction() {
        XCTAssertFalse(scrollDayShortcut(.library, 496, 17))
        XCTAssertTrue(scrollDayShortcut(.library, 496, 28))
        XCTAssertTrue(scrollDayShortcut(.profile, 320, 17))
        XCTAssertFalse(scrollDayShortcut(.profile, 842, 28))
        XCTAssertFalse(scrollDayShortcut(.day, 320, 34))
        XCTAssertFalse(scrollDayShortcut(.document, 320, 34))
    }

    func testShortcutChecksCurrentAssignmentAndPendingWork() {
        XCTAssertNil(dayShortcut(job, visit, "other", [:], []))
        XCTAssertNil(dayShortcut(job, visit.adding(["job_id": "other"]), "u", [:], []))
        XCTAssertNil(dayShortcut(job, visit.adding(["equipment_at_start": ["id": "old"]]), "u", [:], []))
        XCTAssertEqual(dayShortcut(job, visit, "u", [:], [])?.route, Route(.visit, "v", "j"))
        let draft = Route(.repair, "j", "a", 2)
        XCTAssertEqual(dayShortcut(job, visit, "u", [draft.draft: ["notes": "waiting"]], [])?.route, draft)
        let close = change("v", "/sessions/v/close", [:])
        XCTAssertEqual(dayShortcut(job, visit, "u", [:], [close])?.route, Route(.sync))
    }

    func testSearchNeverIncludesUnrelatedQueuedJobsOrReplacesNewerData() {
        let pending = change("one", "/jobs", ["id": "one", "reported_fault": "Rattle"])
        let stored = job.adding([
            "asset": ["site_address": "1 North Lane", "manufacturer_text": "Aero", "model_text": "C14"]
        ])
        XCTAssertEqual(listJobs([stored], [pending], .find, "north", false).map(\.id), ["j"])
        XCTAssertEqual(listJobs([stored], [pending], .find, "Aero C14", true).map(\.id), ["j"])
        XCTAssertEqual(listJobs([], [pending], .find, "ratt", true).map(\.id), ["one"])
        let saved = listJobs([job], [change("j", "/jobs", ["id": "j"])], .day, "", false)
        XCTAssertEqual(saved.first?.int("version"), 2)
        XCTAssertTrue(listJobs([stored], [pending], .history, "", false).isEmpty)
    }

    @MainActor func testSavedHistoryIncludesOtherPagesByCompletionDate() async throws {
        let work = try ServiceStub().restore("u")
        try work.store(
            historyPath,
            [
                "items": [
                    job.adding([
                        "status": "closed", "closed_at": "2026-01-02T10:00:00Z",
                        "opened_at": "2026-01-02T09:00:00Z",
                    ])
                ]
            ])
        try work.store(
            "/jobs/k",
            job.adding([
                "id": "k", "status": "cancelled", "closed_at": "2026-01-03T10:00:00Z",
                "opened_at": "2026-01-01T09:00:00Z", "session": Record(),
            ]))
        let history = try await work.get(historyPath)
        XCTAssertTrue(history.flag("saved"))
        XCTAssertEqual(history.rows("items").map(\.id), ["k", "j"])
    }
}
