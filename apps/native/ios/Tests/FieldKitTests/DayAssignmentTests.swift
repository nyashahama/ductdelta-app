import XCTest

@testable import FieldKit

final class DayAssignmentTests: XCTestCase {
    private let job: Record = ["id": "job", "version": 3, "status": "open", "assigned_to": "tech"]
    private let person: Record = ["id": "tech", "name": "  Avery\n  Lee  ", "active": true]
    private let another = "Assigned to another technician"

    func testDayAndNormalizedJobsUseTheSameAssignment() throws {
        let row = job.adding(["details": ["assignee": person]])
        let listed = try XCTUnwrap(listJobs([row], [], .day, "", false).first)
        for current in [row, listed, try checkedJob(row)] {
            XCTAssertEqual(assignedToLabel(current, "tech"), "Assigned to you")
            XCTAssertEqual(assignedToLabel(current, "lead"), "Assigned to Avery Lee")
        }
        let inactive = job.adding(["assignee": person.adding(["active": false])])
        XCTAssertEqual(assignedToLabel(inactive, "lead"), "Assigned to Avery Lee (inactive)")
    }

    func testReassignmentCannotCarryAnEarlierNameOrAccountState() {
        let inactive = person.adding(["active": false])
        let old = job.adding(["version": 2, "assignee": inactive])
        let mixed = job.adding(["details": old])
        for current in [
            job, job.adding(["version": 0, "assignee": inactive]),
            old.adding(["version": 3, "assigned_to": "other"]),
            mixed, mixed.adding(old),
            job.adding(["details": ["id": "other-job", "assignee": inactive] as Record]),
            job.adding(["details": ["assigned_to": "other", "assignee": inactive] as Record]),
            job.adding(["assignee": inactive, "details": ["assignee": person]]),
        ] {
            XCTAssertEqual(assignedToLabel(current, "lead"), another)
        }
        XCTAssertEqual(assignedToLabel(old.adding(["assigned_to": "lead"]), "lead"), "Assigned to you")
    }

    @MainActor func testSavedDayDoesNotRestoreAnOlderNameForTheSameTechnician() async throws {
        let work = try ServiceStub().restore("lead", role: "lead")
        let path = "/jobs?view=day&assigned=anyone&include=details"
        let previous = job.adding(["version": 2, "details": ["assignee": person]])
        try work.store(path, ["items": [previous]])
        let before = try XCTUnwrap(work.cached(path).rows("items").first)
        XCTAssertEqual(assignedToLabel(before, "lead"), "Assigned to Avery Lee")
        try work.store("/jobs/job", job)
        try work.store(path, ["items": [previous]])
        let after = try XCTUnwrap(work.cached(path).rows("items").first)
        XCTAssertEqual(after.int("version"), 3)
        XCTAssertEqual(assignedToLabel(after, "lead"), another)
    }

    func testIncompleteOrAmbiguousProfilesUseTheGenericLabel() {
        for invalid: Record in [
            ["id": "tech", "name": "Avery"], person.adding(["active": 0]),
            person.adding(["active": "false"]), person.adding(["active": NSNull()]),
            person.adding(["name": 12]), person.adding(["name": " \t "]), person.adding(["id": ""]),
        ] {
            XCTAssertEqual(assignedToLabel(job.adding(["assignee": invalid]), "lead"), another)
        }
    }

    func testUnknownAssignmentsAndUnsentJobsDoNotClaimOwnership() throws {
        let create = change("new", "/jobs", ["id": "new", "reported_fault": "Rattle"])
        let pending = try XCTUnwrap(listJobs([], [create], .day, "", false).first)
        XCTAssertEqual(assignedToLabel(pending, "tech"), "")
        XCTAssertEqual(assignedToLabel(job, ""), "")
        for invalid: Any in [NSNull(), "", "  ", " tech", 12] {
            XCTAssertEqual(assignedToLabel(job.adding(["assigned_to": invalid, "assignee": person]), "tech"), "")
        }
    }
}
