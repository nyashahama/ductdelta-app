import XCTest

@testable import FieldKit

final class PlanTests: XCTestCase {
    let job: Record = ["id": "j", "asset_id": "a", "version": 2, "assigned_to": "tech", "status": "open"]
    let plan: Record = [
        "owner_id": "owner", "owner_active": true, "overdue": false, "owner_name": "Alex", "job_id": "j",
        "result": "awaiting_part", "summary": "Part ordered", "next_action": "Check delivery",
        "update_by": "2032-02-29",
    ]
    func testCalendarRespectsTheCompanyDayAndAcceptedDraftFormats() throws {
        let today = "2032-02-28"
        let date = try XCTUnwrap(PlanCalendar("20320229", [:], today))
        XCTAssertEqual(PlanCalendar.text(date.selection), "2032-02-29")
        XCTAssertEqual(PlanCalendar.text(date.minimum), today)
        for value in ["", "2032-02", "2031-02-29", "2032-02-27"] {
            let fallback = try XCTUnwrap(PlanCalendar(value, [:], today))
            XCTAssertEqual(PlanCalendar.text(fallback.selection), today)
        }
        let expired = plan.adding(["overdue": true])
        let corrected = try XCTUnwrap(PlanCalendar(today, expired, today))
        XCTAssertEqual(PlanCalendar.text(corrected.minimum), "2032-03-01")
        XCTAssertEqual(corrected.selection, corrected.minimum)
        let later = try XCTUnwrap(PlanCalendar("", expired, "2032-03-08"))
        XCTAssertEqual(PlanCalendar.text(later.minimum), "2032-03-08")
    }

    func testOfficeMustConfirmTheUpdateIsStillCurrent() {
        let state: Record = ["job": job, "pending": plan]
        for invalid: Any? in [nil, NSNull(), "true", "false", 1, 0] {
            var unverified = plan
            unverified["overdue"] = invalid
            let fresh = state.adding(["pending": unverified])
            XCTAssertEqual(savedDateWarning(unverified, "2032-02-29"), PlanStrings.unverifiedDate)
            XCTAssertNil(customerPlanText(fresh, "j", "a", "2032-02-29"))
            XCTAssertFalse(samePlan(state, fresh))
        }
    }

    func testNeverCopyUnconfirmedOrExpiredPlan() {
        let day = "2032-02-29"
        let state: Record = ["job": job, "pending": plan]
        XCTAssertNotNil(customerPlanText(state, "j", "a", day))
        XCTAssertNil(customerPlanText(state, "j", "b", day))
        XCTAssertNil(customerPlanText(state, "j", "a", "2032-03-01"))
        for change: Record in [
            ["overdue": true], ["owner_active": false], ["job_id": "other"], ["update_by": "2033-02-29"],
            ["next_action": ""],
        ] {
            let other = state.adding(["pending": plan.adding(change)])
            XCTAssertNil(customerPlanText(other, "j", "a", day))
        }
        XCTAssertFalse(samePlan(state, state.adding(["pending": plan.adding(["owner_id": "other"])])))
        XCTAssertFalse(samePlan(state, state.adding(["job": job.adding(["version": 3])])))
        XCTAssertTrue(samePlan(state, state))
        XCTAssertTrue(planReceipt(job, "j", "a", 1))
        XCTAssertFalse(planReceipt(job, "j", "b", 1))
        XCTAssertFalse(planReceipt(job, "j", "a", 2))
    }

    @MainActor func testChangedPromiseAndDepartureBothLeaveClipboardUntouched() async throws {
        let service = ServiceStub()
        let w = try service.restore()
        let m = FieldModel(workspace: w, specs: [:])
        m.signedIn = true
        let state: Record = ["job": job, "pending": plan.adding(["update_by": "2099-01-01"])]
        let changed = state.adding(["pending": state.obj("pending").adding(["summary": "Delivery delayed"])])
        service.request = { _, _ in state }
        try await m.open(Route(.plan, "j", "a", 2))
        var count = 0
        func copy(_ text: String) -> Bool {
            count += 1
            return true
        }
        let malformed = state.obj("pending").adding(["overdue": "true"])
        service.request = { _, _ in state.adding(["pending": malformed]) }
        m.recheckPlan(state, copy: copy)
        while m.busy { await Task.yield() }
        XCTAssertEqual(count, 0)
        service.request = { _, _ in changed }
        m.recheckPlan(state, copy: copy)
        while m.busy { await Task.yield() }
        XCTAssertEqual(count, 0)
        XCTAssertEqual(m.record.obj("pending").str("summary"), "Delivery delayed")
        m.recheckPlan(m.record, copy: copy)
        while m.busy { await Task.yield() }
        XCTAssertEqual(count, 1)
        m.recheckPlan(m.record, copy: copy)
        m.pause()
        while m.busy { await Task.yield() }
        XCTAssertEqual(count, 1)
    }

    func testCompanyCalendar() {
        XCTAssertEqual(planDate("20320229"), "2032-02-29")
        XCTAssertNil(planDate("2031-02-29"))
        XCTAssertNil(planDate("2031-2-1"))
        XCTAssertNil(planDate("2031-00-01"))
        XCTAssertEqual(planDate("2031-05-16"), "2031-05-16")
    }
}
