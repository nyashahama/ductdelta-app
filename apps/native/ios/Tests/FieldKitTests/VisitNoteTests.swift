import XCTest

@testable import FieldKit

final class VisitNoteTests: XCTestCase {
    private let route = Route(.visit, "visit", "job")
    private let visit: Record = ["id": "visit", "job_id": "job", "status": "active"]
    private var job: Record {
        [
            "id": "job", "assigned_to": "tech", "status": "in_progress",
            "asset_id": "unit", "asset": ["id": "unit"], "session": visit,
        ]
    }

    func testLateKeyboardUpdateCannotRestoreASavedNoteOrReplaceNewWork() {
        let visit = VisitTools(id: "visit", job: "job", unit: "unit", epoch: 7)
        let editor = VisitNoteEditor(visit)
        var draft = ""
        func update(_ text: String) {
            if editor.accepts(visit) { draft = text }
        }
        update("Vent checked")
        XCTAssertEqual(draft, "Vent checked")
        XCTAssertFalse(editor.accepts(nil))
        XCTAssertFalse(editor.accepts(VisitTools(id: "visit", job: "job", unit: "unit", epoch: 8)))
        editor.close()
        draft = ""
        update("Vent checked")
        XCTAssertEqual(draft, "")
        let next = VisitNoteEditor(visit)
        XCTAssertTrue(next.accepts(visit))
        draft = "Belt replaced"
        editor.close()
        update("Vent checked!")
        XCTAssertEqual(draft, "Belt replaced")
        XCTAssertTrue(next.accepts(visit))
    }

    func testNoToolsOnLogsOrAfterAnAssignmentChange() throws {
        let current = try XCTUnwrap(visitTools(route, job, visit, "tech", [], 7))
        XCTAssertNil(visitTools(Route(.log, "visit", "job"), job, visit, "tech", [], 7))
        XCTAssertNil(visitTools(Route(.visit, "visit", "other"), job, visit, "tech", [], 7))
        XCTAssertNil(visitTools(route, job, visit, "other", [], 7))
        XCTAssertNil(visitTools(route, job.adding(["asset": ["id": "other"]]), visit, "tech", [], 7))
        XCTAssertNil(visitTools(route, job, visit.adding(["status": "closed"]), "tech", [], 7))
        XCTAssertNil(visitTools(route, job, visit, "tech", [change("visit", "/sessions/visit/abandon", [:])], 7))
        let newLogin = try XCTUnwrap(visitTools(route, job, visit, "tech", [], 8))
        XCTAssertNil(current.note("Vent checked", newLogin))
        let row = try XCTUnwrap(current.note("  Vent checked ", current))
        XCTAssertEqual(row.str("resource_id"), "visit")
        XCTAssertEqual(row.obj("body").obj("payload").str("text"), "Vent checked")
    }

    func testCountCodePointsBeforeSendingNotesAndAnswers() throws {
        let target = try XCTUnwrap(visitTools(route, job, visit, "tech", [], 7))
        let limit = String(repeating: "🧰", count: 4000)
        XCTAssertNotNil(target.note(limit, target))
        XCTAssertTrue(VisitText(limit).enabled)
        for text in [" \n", "A\u{0}B", limit + "a"] {
            XCTAssertFalse(VisitText(text).enabled)
            XCTAssertNil(target.note(text, target))
        }
        XCTAssertFalse(VisitText(limit + "a").problem.isEmpty)
    }
}
