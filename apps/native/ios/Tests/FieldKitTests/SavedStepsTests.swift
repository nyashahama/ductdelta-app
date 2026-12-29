import XCTest

@testable import FieldKit

final class SavedStepsTests: XCTestCase {
    private let a = uuid7(), b = uuid7(), unit = uuid7()
    private func step(_ n: Int, _ seq: Int) -> Record {
        let ref: Record = ["source": "page", "id": "p", "claim": "Test", "verified": true]
        let card: Record = [
            "kind": "test", "title": "Voltage", "instruction": "Check the reading", "citations": [ref],
            "expected": ["unit": "VAC", "value": 24] as Record,
        ]
        let validation: Record = ["evidence_reviewed": true, "unverified_claims": false, "escalation": false]
        let p: Record = ["step_number": n, "for_seq": seq - 1, "card": card, "validation": validation]
        return ["kind": "step_card", "seq": seq, "payload": p]
    }
    private func visit(_ extra: [Record] = []) -> Record {
        let events: [Record] = [
            step(1, 2),
            [
                "kind": "reading", "seq": 3, "id": "meter",
                "payload": ["for_card_seq": 2, "quantity": ["unit": "VAC", "value": 24] as Record] as Record,
            ],
            step(5, 10),
        ]
        return ["id": a, "job_id": b, "status": "active", "events": events + extra]
    }

    @MainActor func testOrderByCheckAndWithholdIncompatibleReadingLinks() async throws {
        let work = try ServiceStub().restore()
        let job: Record = [
            "id": b, "assigned_to": "tech", "status": "in_progress", "version": 2, "asset_id": unit,
            "asset": ["id": unit, "site_name": "Grove Bakery"],
            "session": ["id": a, "job_id": b, "status": "active"],
        ]
        try work.store("/jobs/" + b, job)
        try work.store("/sessions/" + a, visit())
        let one = Route(.reading, a, b, 2)
        let five = Route(.reading, a, b, 10)
        for key in [five.draft, one.draft] {
            try work.saveDraft(key, fields: ["reading": "12.", "unit": "VAC"])
        }
        XCTAssertEqual(orderedDraftKeys(work.drafts), [one.draft, five.draft])
        let choices = work.draftChoices(.gmt)
        XCTAssertEqual(choices[one.draft]?.detail, "Grove Bakery\nStep 1")
        XCTAssertEqual(choices[five.draft]?.detail, "Grove Bakery\nStep 5")
        try work.saveDraft(one.draft, fields: ["reading": "12.", "unit": "psig"])
        XCTAssertNil(work.draftChoices(.gmt)[one.draft]?.route)
        XCTAssertEqual(work.draftChoices(.gmt)[five.draft]?.route, five)
    }

    @MainActor func testReviewShowsOnlyThisCheckAndRejectsChangedAnswersAndDrafts() async throws {
        let work = try ServiceStub().restore()
        let job: Record = [
            "id": b, "assigned_to": "tech", "status": "in_progress", "version": 2,
            "asset_id": unit, "asset": ["id": unit], "session": ["id": a, "job_id": b, "status": "active"],
        ]
        let one = Route(.reading, a, b, 2)
        let five = Route(.reading, a, b, 10)
        for key in [one.draft, five.draft] { try work.saveDraft(key, fields: ["reading": "23.", "unit": "VAC"]) }
        let previous = try XCTUnwrap(work.earlierReading(one, job, visit()))
        XCTAssertEqual(previous.step, 1)
        XCTAssertEqual(previous.value, "23.")
        XCTAssertEqual(previous.recorded, "24")
        XCTAssertNil(work.earlierReading(five, job, visit()))
        XCTAssertNil(work.earlierReading(one, job.adding(["assigned_to": "other"]), visit()))
        XCTAssertNil(work.earlierReading(one, job, visit().adding(["equipment_at_start": ["id": "other"]])))
        let answer: Record = ["for_card_seq": 2, "quantity": ["unit": "VAC", "value": 24.5] as Record]
        let corrected: Record = [
            "kind": "correction", "id": "updated", "seq": 11,
            "payload": ["corrects_seq": 3, "expected_result_id": "meter", "replacement": answer] as Record,
        ]
        let changed = visit([corrected])
        let updated = try XCTUnwrap(work.earlierReading(one, job, changed))
        XCTAssertEqual(updated.recorded, "24.5")
        try work.store("/jobs/" + b, job)
        try work.store(one.path, changed)
        // The confirmation is still showing 24 when a background refresh saves 24.5.
        XCTAssertThrowsError(try work.discardEarlierReading(previous, one, job, visit()))
        XCTAssertEqual(work.drafts.obj(one.draft).str("reading"), "23.")
        XCTAssertThrowsError(try work.discardEarlierReading(previous, one, job, changed))
        let skip: Record = [
            "kind": "skip", "id": "later", "seq": 12,
            "payload": ["for_card_seq": 10, "reason": "no_tool"] as Record,
        ]
        XCTAssertEqual(work.earlierReading(five, job, visit([skip]))?.recorded, "Skipped")
        XCTAssertNil(work.earlierReading(five, job, visit([skip.adding(["pending": true])])))
        try work.saveDraft(one.draft, fields: ["reading": "23.4", "unit": "VAC"])
        XCTAssertThrowsError(try work.discardEarlierReading(updated, one, job, changed))
        try work.discardEarlierReading(XCTUnwrap(work.earlierReading(one, job, changed)), one, job, changed)
        XCTAssertNil(work.drafts[one.draft])
        XCTAssertEqual(work.drafts.obj(five.draft).str("reading"), "23.")
        XCTAssertTrue(work.queue.isEmpty)
    }
}
