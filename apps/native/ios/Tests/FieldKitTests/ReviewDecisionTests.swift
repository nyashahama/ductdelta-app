import XCTest

@testable import FieldKit

final class ReviewDecisionTests: XCTestCase {
    func testOnlyTheDeliveredCurrentReportGetsSuccessFeedback() {
        let route = Route(.report, "fix")
        let report: Record = [
            "id": "fix", "version": 1, "current_for_job": true, "confirmed_at": "2026-11-08T12:00:00Z",
            "job_id": "job", "session_id": "visit",
        ]
        let body: Record = ["fix_record": ["id": "fix"]]
        let job = change("job", "/jobs/job/close", body)
        let visit = change("visit", "/sessions/visit/close", body)
        XCTAssertTrue(deliveredReport(route, report, [job], waiting: false))
        XCTAssertTrue(deliveredReport(route, report, [visit], waiting: false))
        XCTAssertFalse(deliveredReport(route, report, [job], waiting: true))
        XCTAssertFalse(deliveredReport(Route(.sync, "fix"), report, [job], waiting: false))
        for changes: [Record] in [
            [], [job, visit], [change("job", "/jobs/job/close", ["fix_record": ["id": "other"]])],
            [change("other", "/sessions/other/close", body)], [change("other", "/jobs/other/close", body)],
            [change("job", "/jobs/job", body, method: "PATCH")],
        ] {
            XCTAssertFalse(deliveredReport(route, report, changes, waiting: false))
        }
        for change: Record in [["id": "other"], ["current_for_job": false], ["saved": true],
                              ["version": 0], ["confirmed_at": ""]] {
            XCTAssertFalse(deliveredReport(route, report.adding(change), [job], waiting: false))
        }
    }

    func testOnlyOutcomeSourceCanConfirmHeldOrCallback() {
        let saved: Record = [
            "saved": true, "reviewed_at": "2026-11-08T12:00:00Z", "reviewed_by": "lead",
            "service_result": "restored", "outcome": "held",
        ]
        for change: Record in [
            [:], ["outcome_source": NSNull()], ["outcome_source": "labeller"],
            ["outcome_source": "future"], ["outcome_source": true],
        ] {
            let report = saved.adding(change)
            XCTAssertEqual(ReviewDecision(report).label, "No verified decision")
            XCTAssertEqual(ReviewDecision(report.adding(["outcome": "callback"])).label, "Possible callback")
        }
        XCTAssertEqual(ReviewDecision(saved.adding(["outcome_source": "lead"])).label, "Lead confirmed the repair held")
        let callback = ReviewDecision(["outcome": "callback", "outcome_source": "lead"])
        XCTAssertEqual(callback.label, "Confirmed callback")
        XCTAssertNil(callback.reviewedAt)
    }

    func testReviewDateAndTeamNoteAreIndependentOfOutcome() {
        let date = "2026-11-09T00:30:00.123456+02:00"
        let review = ReviewDecision([
            "outcome": "pending", "reviewed_at": date, "team_note": "  Check filter.\nCall lead.  ",
        ])
        XCTAssertEqual(review.label, "Awaiting a decision")
        XCTAssertEqual(review.reviewedAt, date)
        XCTAssertEqual(review.teamNote, "Check filter.\nCall lead.")
        for value: Any in [NSNull(), false, "", "2026-02-30T12:00:00Z", "2026-11-09T00:30:00Zextra"] {
            let old = ReviewDecision([
                "outcome": "future", "outcome_source": "lead", "reviewed_at": value,
                "team_note": " \n", "notes": "Service notes",
            ])
            XCTAssertEqual(old.label, "No verified decision")
            XCTAssertNil(old.reviewedAt)
            XCTAssertNil(old.teamNote)
        }
        XCTAssertEqual(ReviewDecision([:]).label, "No verified decision")
    }
}
