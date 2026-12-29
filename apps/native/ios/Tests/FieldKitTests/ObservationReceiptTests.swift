import XCTest

@testable import FieldKit

final class ObservationReceiptTests: XCTestCase {
    private func receipt(_ row: Record, _ payload: Record) -> Record {
        let saved = row.obj("body").adding(["seq": 6, "actor": "tech", "actor_user_id": "tech", "payload": payload])
        let session = ["id": "visit", "job_id": "job", "status": "active"]
        return ["session": session, "event": saved]
    }

    func testTheSameIDAndCardDoNotConfirmADifferentObservation() {
        let pairs: [(String, Record, Record)] = [
            ("answer", ["choice": "Yes"], ["choice": "No"]),
            ("answer", ["text": "Slow"], ["text": "Stopped"]),
            ("skip", ["reason": "no_tool"], ["reason": "no_access"]),
            ("feedback", ["reason": "unsafe_suggestion", "note": "Hot"], ["note": "Cold"]),
            ("feedback", ["reason": "other", "request_alternative": true], ["request_alternative": 1]),
            (
                "reading", ["quantity": ["value": 20, "unit": "degC"] as Record],
                ["quantity": ["value": 21, "unit": "degC"] as Record]
            ),
        ]
        for (kind, fields, change) in pairs {
            let row = event("visit", kind, fields.adding(["for_card_seq": 2]))
            let sent = row.obj("body").obj("payload")
            XCTAssertTrue(validReceipt(row, receipt(row, sent)), kind)
            XCTAssertFalse(validReceipt(row, receipt(row, sent.adding(change))), kind)
            XCTAssertFalse(validReceipt(row, receipt(row, sent.adding(["v": 2]))), kind)
        }
    }

    @MainActor func testWrongAnswerStaysInTheJournalUntilAMatchingRetry() async throws {
        let api = ServiceStub()
        let work = try api.restore()
        let row = event("visit", "answer", ["for_card_seq": 2, "text": "Slow"])
        try work.enqueue([row])
        let sent = row.obj("body").obj("payload")
        func response(_ value: Record) -> Record {
            ["results": [["id": row.id, "status": 201, "body": receipt(row, value)] as Record]]
        }
        let wrong = response(sent.adding(["text": "Stopped"]))
        api.request = { _, _ in wrong }
        try await work.sync()
        let again = try api.restore()
        XCTAssertEqual(again.queue.map(\.id), [row.id])
        XCTAssertTrue(again.queue.first?.flag("awaiting_confirmation") == true)
        XCTAssertTrue(try again.cached("/sessions/visit").isEmpty)
        let correct = response(sent)
        api.request = { _, body in
            XCTAssertEqual(body?.rows("mutations").first?.obj("body").id, row.obj("body").id)
            return correct
        }
        try await again.sync()
        let saved = try api.restore()
        XCTAssertTrue(saved.queue.isEmpty)
        XCTAssertEqual(try saved.cached("/sessions/visit").rows("events").first?.obj("payload").str("text"), "Slow")
    }

    func testCorrectionConfirmsTheResolvedTargetAndReplacement() {
        let replacement: Record = ["v": 1, "for_card_seq": 2, "text": "Stopped"]
        let row = event(
            "visit", "correction",
            [
                "corrects_seq": 3, "expected_result_id": "last", "replacement": replacement,
            ])
        let resolved: Record = ["v": 1, "corrects_seq": 3, "expected_result_seq": 4, "replacement": replacement]
        XCTAssertTrue(validReceipt(row, receipt(row, resolved)))
        XCTAssertFalse(validReceipt(row, receipt(row, resolved.adding(["corrects_seq": 5]))))
        XCTAssertFalse(validReceipt(row, receipt(row, resolved.adding(["expected_result_seq": 6]))))
        let wrong = resolved.adding(["replacement": replacement.adding(["text": "Running"])])
        XCTAssertFalse(validReceipt(row, receipt(row, wrong)))
    }

    @MainActor func testResolvedIDsMustAgreeWithTheSavedLog() async throws {
        let api = ServiceStub()
        let work = try api.restore()
        let value: Record = ["v": 1, "for_card_seq": 2, "text": "Slow"]
        let original: Record = ["id": "original", "seq": 3, "kind": "answer", "payload": value]
        let row = event(
            "visit", "correction",
            [
                "corrects_event_id": "original", "expected_result_id": "original", "replacement": value,
            ])
        try work.store("/sessions/visit", receipt(row, [:]).obj("session").adding(["events": [original]]))
        try work.enqueue([row])
        for (target, expected) in [(4, 4), (3, 4), (3, 3)] {
            let body = receipt(
                row,
                [
                    "v": 1, "corrects_seq": target, "expected_result_seq": expected, "replacement": value,
                ])
            api.request = { _, _ in ["results": [["id": row.id, "status": 201, "body": body] as Record]] }
            let again = try api.restore()
            try await again.sync()
            let confirmed = target == 3 && expected == 3
            XCTAssertEqual(again.queue.isEmpty, confirmed)
            XCTAssertEqual(try again.cached("/sessions/visit").rows("events").count, confirmed ? 2 : 1)
        }
    }
}
