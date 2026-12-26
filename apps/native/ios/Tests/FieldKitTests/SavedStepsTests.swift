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
}
