import XCTest

@testable import FieldKit

final class DayFocusTests: XCTestCase {
    private func job(_ id: String, _ status: String = "active") -> Record {
        [
            "id": id, "version": 2, "assigned_to": "tech", "status": "in_progress", "asset_id": "unit",
            "session": ["id": "visit-" + id, "job_id": id, "status": status],
        ]
    }

    func testDayOrderAndCurrentSelectionUseTheLoadedAssignment() {
        let first = job("one")
        let second = job("two", "concluded")
        let rows = [job("team").adding(["assigned_to": "other"]), first, second]
        XCTAssertEqual(chooseDayJob(rows, "tech", [])?.id, "one")
        XCTAssertEqual(chooseDayJob(rows, "tech", [], "two")?.obj("session").id, "visit-two")
        XCTAssertEqual(chooseDayJob(rows, "tech", [], "gone")?.id, "one")
        let reassigned = second.adding(["version": 3, "assigned_to": "other"])
        XCTAssertEqual(chooseDayJob(rows + [reassigned], "tech", [], "two")?.id, "one")
        XCTAssertNil(chooseDayJob([reassigned, second], "tech", [], "two"))
        XCTAssertNil(chooseDayJob([second, second.adding(["assigned_to": "other"])], "tech", []))
        XCTAssertNil(chooseDayJob(rows, "lead", []))
    }

    func testOnlyMatchingUnfinishedDiagnosesCanBeSelected() {
        let row = job("one")
        let visit = row.obj("session")
        let details: Record = ["asset": ["id": "unit"], "session": visit]
        var nested = row
        nested.removeValue(forKey: "session")
        nested["details"] = details
        XCTAssertEqual(chooseDayJob([nested], "tech", [])?.obj("session").id, visit.id)
        for invalid in [
            job("one", "closed"), job("one", "abandoned"), row.adding(["status": "open"]),
            row.adding(["status": "closed"]), row.adding(["session": Record()]),
            row.adding(["session": visit.adding(["job_id": "other"])]),
            row.adding(["session": visit.adding(["equipment_at_start": ["id": "old"]])]),
            nested.adding(["assigned_to": "other", "details": details.adding(["assigned_to": "tech"])]),
        ] {
            XCTAssertNil(chooseDayJob([invalid], "tech", [], "one"))
        }
    }

    func testOverlappingPagesKeepProgressOnlyForTheSameDiagnosis() {
        let row = job("one")
        let visit = row.obj("session")
        let ahead = row.adding(["session": visit.adding(["step_count": 4])])
        let replaced = row.adding(["session": visit.adding(["id": "replacement", "step_count": 1])])
        XCTAssertEqual(chooseDayJob([ahead, row], "tech", [])?.obj("session").int("step_count"), 4)
        XCTAssertEqual(row.obj("session").int("step_count"), 0)
        XCTAssertNil(chooseDayJob([ahead, replaced], "tech", []))
        let current = chooseDayJob([ahead, replaced.adding(["version": 3])], "tech", [], "one")
        XCTAssertEqual(current?.obj("session").id, "replacement")
        XCTAssertEqual(current?.obj("session").int("step_count"), 1)
    }

    func testConflictsSkipOnlyThatVisitAndQueuedDecisionsStillAllowProgress() {
        let one = job("one")
        let two = job("two")
        let decision = event("visit-one", "answer", ["text": "Yes"])
        XCTAssertEqual(chooseDayJob([one, two], "tech", [decision])?.id, "one")
        for change in [
            change("one", "/jobs/one", [:], method: "PATCH"),
            change("visit-one", "/sessions/visit-one/close", [:]),
            change("visit-one", "/sessions/visit-one/abandon", [:]),
            decision.adding(["error": ["status": 409]]),
        ] {
            XCTAssertEqual(chooseDayJob([one, two], "tech", [change], "one")?.id, "two")
        }
        XCTAssertNil(chooseDayJob([one.adding(["pending": true]), two.adding(["refused": true])], "tech", []))
    }
}
