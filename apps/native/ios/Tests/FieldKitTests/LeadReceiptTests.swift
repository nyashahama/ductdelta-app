import XCTest

@testable import FieldKit

final class LeadReceiptTests: XCTestCase {
    private let sent: Record = [
        "id": "request", "job_id": "job", "session_id": "visit", "requested_by": "tech",
        "recipient_id": "lead", "question": "Check the panel?", "status": "sent",
        "requested_at": "2026-07-01T12:20:00Z",
    ]
    private var acknowledged: Record {
        sent.adding(["status": "acknowledged", "acknowledged_at": "2026-07-01T12:21:00Z"])
    }
    private var answer: Record {
        acknowledged.adding([
            "status": "answered", "answered_at": "2026-07-01T12:22:00Z", "reply": "Review the label.",
        ])
    }

    private func matches(_ row: Record) -> Bool {
        sentQuestion(row, "request", "visit", "tech", "lead", "Check the panel?")
    }

    func testRetryCanReturnALaterStateOfTheSameRequest() {
        let cancelled = ["status": "cancelled", "cancelled_at": "2026-07-01T12:23:00Z"]
        for row in [sent, acknowledged, answer] { XCTAssertTrue(matches(row)) }
        for row in [sent, acknowledged] {
            XCTAssertTrue(matches(row.adding(cancelled)))
            XCTAssertTrue(matches(row.adding(["status": "ended"])))
        }
        XCTAssertTrue(sentReply(answer, "request", "lead", "Review the label."))
        XCTAssertFalse(sentReply(answer, "request", "lead", "Review the other label."))
    }

    func testIncompleteOrContradictoryReceiptCannotRetireTheDraft() {
        XCTAssertTrue(sameQuestion(acknowledged, sent))
        XCTAssertTrue(sameQuestion(answer, sent))
        XCTAssertFalse(sameQuestion(answer.adding(["question": "Wrong question"]), sent))
        XCTAssertFalse(sameQuestion(acknowledged.adding(["job_id": "other"]), sent))
        XCTAssertFalse(sameQuestion(acknowledged.adding(["status": "sent"]), sent))
        for field in [
            "id", "session_id", "job_id", "question", "requested_by", "recipient_id", "requested_at", "status",
        ] {
            XCTAssertFalse(matches(sent.adding([field: ""])), field)
            XCTAssertFalse(sentReply(answer.adding([field: ""]), "request", "lead", "Review the label."), field)
        }
        for status in ["pending", "answered", "acknowledged", "cancelled"] {
            XCTAssertFalse(matches(sent.adding(["status": status])), status)
        }
        XCTAssertFalse(matches(sent.adding(["question": "Check the fan?"])))
        XCTAssertFalse(matches(answer.adding(["status": "sent"])))
        XCTAssertFalse(matches(answer.adding(["reply": " "])))
        XCTAssertFalse(matches(acknowledged.adding(["acknowledged_at": "yesterday"])))
        XCTAssertFalse(sentReply(answer.adding(["answered_at": ""]), "request", "lead", "Review the label."))
        XCTAssertFalse(sentReply(answer.adding(["saved": true]), "request", "lead", "Review the label."))
    }
}
