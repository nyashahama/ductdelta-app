import XCTest

@testable import FieldKit

final class EndVisitTests: XCTestCase {
    let route = Route(.visit, "visit", "job")
    let reading = Route(.reading, "visit", "job", 2).draft
    let visit: Record = ["id": "visit", "job_id": "job", "status": "active"]
    let fields = ["end": "escalated", "endNote": "  Call Pat at the desk.  "]

    @MainActor func testEndMatchesTheReviewedDraftsAndResumesWithoutWaiting() async throws {
        let api = ServiceStub()
        let work = try api.restore()
        let job: Record = [
            "id": "job", "asset_id": "unit", "asset": ["id": "unit"], "assigned_to": "tech",
            "status": "in_progress", "version": 2, "session": visit,
        ]
        let target = try XCTUnwrap(visitTools(route, job, visit, "tech", [], work.epoch))
        try work.store("/jobs/job", job)
        try work.store(route.path, visit)
        try work.saveDraft(route.draft, fields: fields)
        let first = VisitEnding(target, fields, work.drafts)
        XCTAssertEqual(first.label, "End diagnosis")
        try work.saveDraft(reading, fields: ["reading": "3."])
        let review = VisitEnding(target, fields, work.drafts)
        XCTAssertTrue(review.detail.contains("reading"))
        XCTAssertEqual(review.label, "End and discard drafts")
        XCTAssertThrowsError(try work.queueEnd(first))
        try work.store("/jobs/job", job.adding(["assigned_to": "elsewhere"]))
        XCTAssertThrowsError(try work.queueEnd(review))
        try work.store("/jobs/job", job)
        try work.saveDraft(reading, fields: ["reading": "3.5"])
        XCTAssertThrowsError(try work.queueEnd(review))
        XCTAssertTrue(work.queue.isEmpty)
        try work.queueEnd(VisitEnding(target, fields, work.drafts))
        XCTAssertTrue(work.replayDue)
        XCTAssertThrowsError(try work.queueEnd(review))
        let copy = try api.restore()
        XCTAssertNotNil(copy.drafts[reading])
        let row = try XCTUnwrap(copy.queue.first)
        XCTAssertEqual(row.str("path"), "/v1/sessions/visit/abandon")
        XCTAssertEqual(row.obj("body").str("note"), "Call Pat at the desk.")
        XCTAssertEqual(row.obj("body").str("reason"), "escalated")
        XCTAssertEqual(jobStatus(jobView(job, copy.queue), offline: true), "Ending diagnosis · Waiting to send")
        let sent = row.adding(["status": 409, "error": "Another end"])
        XCTAssertTrue(conflictReview(sent)?.text.contains("Call Pat at the desk.") == true)
    }

    @MainActor func testOnlyDiscardTheReviewedEndRequestAndKeepUnsentWork() async throws {
        let api = ServiceStub()
        let work = try api.restore()
        let note = "Checked 2 labels.\nNeed the roof unit."
        let row = change(
            "visit", route.path + "/abandon", ["event_id": uuid7(), "reason": "wrong_asset", "note": note]
        )
        .adding(["status": 409, "error": "Another end"])
        let second = event("visit", "note", ["text": "Later observation"]).adding(["status": 409, "error": "Ended"])
        try work.enqueue([row, second])
        try work.saveDraft(reading, fields: ["reading": "4.1"])
        let first = try XCTUnwrap(work.queue.first)
        XCTAssertEqual(conflictReview(first)?.text, "Reason\nWrong unit\nNote\n" + note)
        let removal = try XCTUnwrap(work.refusedEvent(first))
        XCTAssertNil(work.refusedEvent(second))
        XCTAssertNil(work.refusedEvent(first.adding(["body": first.obj("body").adding(["reason": "other"])])))
        try work.discardRefusedEvent(removal)
        XCTAssertThrowsError(try work.discardRefusedEvent(removal))
        let again = try api.restore()
        XCTAssertEqual(again.queue.map(\.id), [second.id])
        XCTAssertEqual(again.drafts.obj(reading).str("reading"), "4.1")
        XCTAssertTrue(sendable(again.queue).isEmpty)
    }

    func testEndNoteAndOtherEvidence() {
        let target = VisitTools(id: "visit", job: "job", unit: "unit", epoch: 1)
        let limit = String(repeating: "🧰", count: 2000)
        let repair = Route(.repair, "job", "unit", 2)
        let draft: Record = [repair.draft: ["_evidence": "visit\nclear\n", "action": "Tested"]]
        func item(_ reason: String, _ note: String) -> VisitEnding {
            VisitEnding(target, ["end": reason, "endNote": note, "note": "Different observation"], draft)
        }
        let end = item("wrong_asset", limit)
        XCTAssertTrue(end.problem.isEmpty)
        XCTAssertTrue(end.detail.contains("report"))
        XCTAssertTrue(end.detail.contains("observation"))
        XCTAssertTrue(end.detail.contains("Wrong unit"))
        XCTAssertFalse(item("other", limit + "a").problem.isEmpty)
        XCTAssertFalse(item("escalated", "\0").problem.isEmpty)
        XCTAssertFalse(item("invented", "").problem.isEmpty)
        XCTAssertTrue(item("fixed_without_app", "").problem.isEmpty)
    }
}
