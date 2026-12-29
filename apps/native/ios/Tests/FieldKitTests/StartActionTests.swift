import XCTest

@testable import FieldKit

final class StartActionTests: XCTestCase {
    let route = Route(.start, "job", "unit", 3)
    let job: Record = [
        "id": "job", "version": 3, "assigned_to": "tech", "status": "open",
        "asset_id": "unit", "asset": ["id": "unit"],
    ]
    let visit: Record = ["id": "visit", "job_id": "job", "status": "active"]

    func testStartingRequiresCurrentAssignmentRevisionAndReviewedAudio() {
        func choice(_ data: Record, _ fields: [String: String] = [:]) -> StartAction {
            startAction(route, data, [:], "tech", [], fields)
        }
        XCTAssertEqual(choice(job), .begin)
        XCTAssertEqual(choice(job, ["pendingAudio": "recording"]), .hidden)
        XCTAssertEqual(choice(job, ["_issueAudio": "file", "issueAudio": "ok"]), .begin)
        for patch: Record in [
            ["version": 4], ["assigned_to": "different"], ["asset": ["id": "new"]],
            ["asset_id": "new"], ["id": "other"], ["status": "cancelled"], ["pending": true],
        ] {
            XCTAssertEqual(choice(job.merging(patch) { _, new in new }), .hidden)
        }
        XCTAssertEqual(startAction(Route(.job, "job", "unit", 3), job, [:], "tech", [], [:]), .hidden)
    }

    func testOnlyACurrentActiveComparisonAcceptsObservations() {
        var current = job
        current["version"] = 4
        current["session"] = visit
        XCTAssertEqual(startAction(route, current, [:], "tech", [], [:]), .hidden)
        XCTAssertEqual(startAction(route, current, visit, "tech", [], [:]), .add)
        XCTAssertEqual(startAction(route, current, visit, "tech", [], ["_issueAudio": "file"]), .hidden)
        var ended = visit
        ended["status"] = "concluded"
        XCTAssertEqual(startAction(route, current, ended, "tech", [], [:]), .hidden)
        current["session"] = ended
        XCTAssertEqual(startAction(route, current, visit, "tech", [], [:]), .hidden)
    }
}
