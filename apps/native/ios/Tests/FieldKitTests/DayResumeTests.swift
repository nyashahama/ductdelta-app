import XCTest
@testable import FieldKit

final class DayResumeTests:XCTestCase {
    let visit:Record = ["id":"v","job_id":"j","status":"active"]
    var job:Record { ["id":"j","assigned_to":"tech","version":2,"status":"in_progress","asset_id":"u",
        "external_ref":"WO-5","asset":["id":"u","site_name":"Grove"],"session":visit] }

    @MainActor func testOverviewRequiresTheSameAccountJobUnitAndReadableVisit() async throws {
        let service = ServiceStub(), work = try service.restore()
        let next = try XCTUnwrap(work.dayResume(job,visit,""))
        XCTAssertEqual(next.title,"WO-5 · Grove")
        XCTAssertEqual(next.action.route,Route(.visit,"v","j"))
        XCTAssertNil(work.dayResume(job,[:],""))
        XCTAssertNil(work.dayResume(job,visit.adding(["status":"closed"]),""))
        XCTAssertNil(work.dayResume(job,visit.adding(["equipment_at_start":["id":"other"]]),""))
        XCTAssertNil(work.dayResume(job,visit.adding(["job_id":"other"]),""))
        XCTAssertNil(try service.restore("other").dayResume(job,visit,""))
        try work.enqueue([change("v","/sessions/v/close",[:])])
        XCTAssertNil(work.dayResume(job,visit,""))
    }

    @MainActor func testGapAndSafetyStopHideAllEarlierInstructionsEvenWithARepairDraft() async throws {
        let work = try ServiceStub().restore()
        let latest = job.adding(["session":visit.adding(["step_count":3])])
        let step = try XCTUnwrap(work.dayResume(latest,visit,""))
        XCTAssertEqual(step.action.title,"Update visit")
        XCTAssertTrue(step.warnings.isEmpty)
        XCTAssertEqual(step.preview,"Update visit · New check available")
        let repair = Route(.repair,"j","u",2)
        try work.saveDraft(repair.draft,fields:["action":"Tightened"])
        XCTAssertEqual(work.dayResume(latest,visit,"")?.action.route,repair)
        let stop:Record = ["seq":1,"kind":"skip","payload":["reason":"unsafe"]]
        let held = try XCTUnwrap(work.dayResume(latest,visit.adding(["events":[stop]]),""))
        XCTAssertEqual(held.action.title,"Review safety stop")
        XCTAssertTrue(held.stopped)
        XCTAssertTrue(held.warnings.isEmpty)
    }
}
