import XCTest

@testable import FieldKit

final class ProposalFeedbackTests: XCTestCase {
    private let route = Route(.visit, "visit", "job")
    private let job: Record = [
        "id": "job", "status": "in_progress", "assigned_to": "tech", "version": 3,
        "asset_id": "unit", "asset": ["id": "unit"],
        "session": ["id": "visit", "job_id": "job", "status": "concluded"],
    ]
    private func proposal(_ action: String = "Replace motor") -> Record {
        let card: Record = [
            "kind": "conclude", "title": "Motor fault", "instruction": "Review the motor",
            "citations": [["source": "page", "id": "page", "claim": "Fan motor", "verified": true] as Record],
            "conclusion": ["cause": "Fan motor", "action": action, "confidence": 0.8] as Record,
        ]
        let payload: Record = [
            "step_number": 1, "for_seq": 1, "card": card,
            "validation": ["evidence_reviewed": true, "unverified_claims": false, "escalation": false],
        ]
        let events: [Record] = [
            ["seq": 1, "kind": "symptom", "payload": ["text": "Fan stalled"]],
            ["id": "card", "seq": 2, "kind": "step_card", "payload": payload],
        ]
        return ["id": "visit", "job_id": "job", "status": "concluded", "step_count": 1, "events": events]
    }

    @MainActor func testUnsafeProposalBeforeAndAfterOfflineAcceptanceStopsEvenAfterDiscard() async throws {
        for accept in [false, true] {
            let api = ServiceStub()
            let work = try api.restore()
            let visit = proposal()
            try work.store("/jobs/job", job)
            try work.store(route.path, visit)
            if accept { _ = try work.queueDecision(route, job, visit, 2, true, [:]) }
            let target = try XCTUnwrap(proposalFeedback(work.displayVisit(visit)))
            let fields = [
                target.reason: "unsafe_suggestion", target.note: "Live terminals", "why": "Prior check",
                "note": "Keep", "reason": "My own finding",
            ]
            let row = try work.queueProposalFeedback(route, job, target, fields)
            let body = row.obj("body")
            let payload = body.obj("payload")
            XCTAssertEqual(row.str("path"), "/v1/sessions/visit/events")
            XCTAssertEqual(body.str("kind"), "feedback")
            XCTAssertEqual(payload.int("v"), 1)
            XCTAssertEqual(payload.int("for_card_seq"), 2)
            XCTAssertEqual(payload.str("reason"), "unsafe_suggestion")
            XCTAssertEqual(payload.str("note"), "Live terminals")
            XCTAssertEqual(payload.bool("request_alternative"), false)
            XCTAssertEqual(
                work.drafts[route.draft] as? [String: String],
                ["why": "Prior check", "note": "Keep", "reason": "My own finding"])
            XCTAssertThrowsError(try work.queueProposalFeedback(route, job, target, fields))
            XCTAssertNil(proposalFeedback(work.displayVisit(visit)))
            XCTAssertNil(acceptedCause(work.displayVisit(visit)))
            try work.discard("visit")
            let restored = try api.restore()
            XCTAssertTrue(restored.displayVisit(visit).rows("events").contains(where: safetyStop))
        }
    }

    @MainActor func testFeedbackCannotMoveToAChangedProposalOrAssignment() async throws {
        let work = try ServiceStub().restore()
        let visit = proposal()
        let target = try XCTUnwrap(proposalFeedback(visit))
        let fields = [target.reason: "other"]
        try work.store("/jobs/job", job)
        try work.store(route.path, proposal("Different repair"))
        XCTAssertThrowsError(try work.queueProposalFeedback(route, job, target, fields))
        try work.store(route.path, visit)
        let reject = change(
            "visit", "/sessions/visit/conclusion", ["event_id": uuid7(), "card_seq": 2, "decision": "reject"])
        try work.enqueue([reject])
        XCTAssertNil(proposalFeedback(work.displayVisit(visit)))
        XCTAssertThrowsError(try work.queueProposalFeedback(route, job, target, fields))
        try work.discard("visit")
        try work.store("/jobs/job", job.adding(["version": 4, "assigned_to": "other"]))
        XCTAssertThrowsError(try work.queueProposalFeedback(route, job, target, fields))
        XCTAssertTrue(work.queue.isEmpty)
    }

    @MainActor func testFeedbackOnConfirmedCauseNeverRequestsAnotherStepOrDuplicatesPendingReport() async throws {
        let work = try ServiceStub().restore()
        let visit = proposal()
        let decision: Record = ["seq": 3, "kind": "conclusion_accepted", "payload": ["card_seq": 2]]
        let accepted = visit.adding(["events": visit.rows("events") + [decision]])
        try work.store("/jobs/job", job)
        try work.store(route.path, accepted)
        let target = try XCTUnwrap(proposalFeedback(accepted))
        let fields = [target.reason: "other"]
        let row = try work.queueProposalFeedback(route, job, target, fields)
        XCTAssertEqual(row.obj("body").obj("payload").bool("request_alternative"), false)
        XCTAssertEqual(acceptedCause(work.displayVisit(accepted)), "Fan motor")
        XCTAssertThrowsError(try work.queueProposalFeedback(route, job, target, fields))
        _ = try work.queueProposalFeedback(route, job, target, [target.reason: "unsafe_suggestion"])
        XCTAssertNil(acceptedCause(work.displayVisit(accepted)))
    }
}
