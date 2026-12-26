import XCTest

@testable import FieldKit

final class VisitStatusTests: XCTestCase {
    private let header: Record = ["id": "visit", "job_id": "work", "status": "active", "step_count": 2]
    private let events: [Record] = [
        ["id": "issue", "seq": 1, "kind": "symptom", "payload": ["text": "Rattle"]],
        [
            "id": "check", "seq": 2, "kind": "step_card",
            "payload": ["step_number": 1, "card": ["kind": "ask"]] as Record,
        ],
        ["id": "answer", "seq": 3, "kind": "answer", "payload": ["for_card_seq": 2, "text": "Yes"] as Record],
        [
            "id": "proposal", "seq": 4, "kind": "step_card",
            "payload": ["step_number": 2, "card": ["kind": "conclude"]] as Record,
        ],
    ]
    private var concluded: Record { header.adding(["status": "concluded", "events": events]) }

    @MainActor func testRejectionReceiptSurvivesDelayedConclusionReadAndRestart() async throws {
        let service = ServiceStub()
        let work = try service.restore()
        let path = "/sessions/visit"
        try work.store(path, concluded)
        let row = change(
            "visit", path + "/conclusion",
            ["event_id": "reject", "decision": "reject", "card_seq": 4, "reason": "Already checked"])
        let rejected: Record = [
            "id": "reject", "seq": 5, "kind": "conclusion_rejected", "actor": "tech", "actor_user_id": "tech",
            "payload": ["v": 1, "card_seq": 4, "reason": "Already checked"] as Record,
        ]
        service.request = { [self] _, _ in
            XCTAssertTrue(try work.rememberReceipt(row, ["session": header, "event": rejected]))
            XCTAssertTrue(awaitingCheck(try work.cached(path)))
            return concluded
        }
        let saved = try await work.get(path)
        XCTAssertEqual(saved.str("status"), "active")
        XCTAssertEqual(saved.rows("events").map(\.id), events.map(\.id) + ["reject"])
        XCTAssertTrue(awaitingCheck(try service.restore().cached(path)))
    }

    func testAlternativeAndCorrectionReopenUntilTheNextProposal() throws {
        let feedback: Record = [
            "id": "feedback", "seq": 5, "kind": "feedback",
            "payload": ["for_card_seq": 4, "request_alternative": true] as Record,
        ]
        let correction: Record = [
            "id": "edit", "seq": 5, "kind": "correction",
            "payload": ["corrects_seq": 3, "replacement": ["for_card_seq": 2, "text": "No"] as Record] as Record,
        ]
        let next: Record = [
            "id": "next", "seq": 6, "kind": "step_card",
            "payload": ["step_number": 3, "card": ["kind": "conclude"]] as Record,
        ]
        for event in [feedback, correction] {
            let active = header.adding(["events": events + [event]])
            XCTAssertTrue(awaitingCheck(try mergeVisit(concluded, active)))
            XCTAssertTrue(awaitingCheck(try mergeVisit(active, concluded)))
            let proposal = concluded.adding(["events": events + [event, next], "step_count": 3])
            XCTAssertEqual(try mergeVisit(active, proposal).str("status"), "concluded")
            XCTAssertEqual(try mergeVisit(proposal, active).str("status"), "concluded")
        }
    }

    func testEarlierActiveReadAndLateReceiptCannotUndoAnEnd() throws {
        let earlier = header.adding(["events": Array(events.prefix(3)), "step_count": 1])
        XCTAssertEqual(try mergeVisit(concluded, earlier).str("status"), "concluded")
        // A replayed start can confirm the second step before the log arrives.
        let summary = header.adding(["status": "concluded"])
        XCTAssertEqual(try mergeVisit(summary, earlier).str("status"), "concluded")
        for status in ["closed", "abandoned"] {
            let ended = concluded.adding(["status": status])
            XCTAssertEqual(try mergeVisit(ended, earlier).str("status"), status)
            XCTAssertEqual(try mergeVisit(concluded, summary.adding(["status": status])).str("status"), status)
        }
    }
}
