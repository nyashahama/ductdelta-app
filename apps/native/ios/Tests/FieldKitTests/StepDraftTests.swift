import XCTest

@testable import FieldKit

final class StepDraftTests: XCTestCase {
    func testConcernPickerRestoresOnlyThisStepAndShowsWhatWillBeSent() throws {
        let draft = StepDraft(4)
        XCTAssertEqual(draft.firstAction(older), .skip)
        var fields = older
        fields[draft.feedback] = "already_checked"
        fields[draft.details] = "PANEL_A"
        XCTAssertEqual(draft.firstAction(fields), .feedback)
        XCTAssertEqual(StepAction.feedback.field(draft), draft.feedback)
        XCTAssertEqual(StepAction.skip.field(draft), draft.skip)
        let sent = try XCTUnwrap(draft.report(StepAction.feedback.rawValue, visit(4), fields))
        XCTAssertEqual(sent.note, "PANEL_A")
        XCTAssertEqual(sent.reason, "already_checked")
        XCTAssertEqual(StepAction.feedback.button(sent), "Request another check")
        XCTAssertFalse(sent.stopsChecks)
        XCTAssertNil(draft.report(StepAction.skip.rawValue, visit(4), fields))
    }

    func testSavedSafetyConcernAppearsFirstAndNamesTheStop() throws {
        let draft = StepDraft(4)
        let skip = [draft.skip: "unsafe", draft.feedback: "already_checked"]
        let feedback = [draft.skip: "no_tool", draft.feedback: "unsafe_suggestion"]
        for (fields, action, title) in [
            (skip, StepAction.skip, "Stop and skip unsafe check"),
            (feedback, StepAction.feedback, "Stop and report safety concern"),
        ] {
            XCTAssertEqual(draft.firstAction(fields), action)
            let report = try XCTUnwrap(draft.report(action.rawValue, visit(4), fields))
            XCTAssertTrue(report.stopsChecks)
            XCTAssertEqual(action.button(report), title)
            XCTAssertTrue(action.reasons.contains(report.reason))
        }
    }

    private let older = [
        "skip": "no_tool", "why": "Unlinked", "feedback": "other", "reason": "Legacy",
        "skip-2": "no_access", "why-2": "Roof", "feedback-2": "wrong_unit_type", "reason-2": "Previous",
        "proposal-note-4": "Suggestion", "proposal-reason-4": "other", "note": "Visit note",
    ]

    func testOnlySubmittedFieldsAreRetiredFromTheMatchingCard() {
        for (kind, reason) in [("skip", "no_tool"), ("feedback", "already_checked")] {
            var fields = older
            fields[kind + "-4"] = reason
            fields["why-4"] = "Details"
            let row = event("visit", kind, ["for_card_seq": 4, "reason": reason, "note": "Details"])
            XCTAssertEqual(remainingVisitFields(fields, row), older)
            XCTAssertEqual(
                remainingVisitFields(fields, event("visit", "answer", ["for_card_seq": 4, "choice": "Yes"])), fields
            )
        }
        let reject = change(
            "visit", "/sessions/visit/conclusion", ["decision": "reject", "card_seq": 4, "reason": "My finding"])
        var fields = older
        fields["reason-4"] = "My finding"
        XCTAssertEqual(remainingVisitFields(fields, reject), older)
    }

    private let route = Route(.visit, "visit", "job")
    private let job: Record = [
        "id": "job", "assigned_to": "tech", "version": 1, "status": "in_progress",
        "asset_id": "unit", "asset": ["id": "unit"],
        "session": ["id": "visit", "job_id": "job", "status": "active"],
    ]

    private func visit(_ seq: Int, proposal: Bool = false) -> Record {
        let ask: Record = [
            "kind": "ask", "title": "Fan", "instruction": "Check the fan", "citations": [] as [Record],
        ]
        let cause: Record = [
            "kind": "conclude", "title": "Fan", "instruction": "Review the motor",
            "citations": [["source": "page", "id": "page", "claim": "Motor", "verified": true] as Record],
            "conclusion": ["cause": "Motor", "action": "Replace motor", "confidence": 0.8] as Record,
        ]
        func check(_ number: Int, _ card: Record) -> Record {
            let payload: Record = [
                "step_number": number / 2, "for_seq": number - 1, "card": card,
                "validation": ["evidence_reviewed": true, "unverified_claims": false, "escalation": false],
            ]
            return ["seq": number, "id": "card-\(number)", "kind": "step_card", "payload": payload]
        }
        var events: [Record] = [["seq": 1, "kind": "symptom"], check(2, ask)]
        if seq == 4 {
            events.append(["seq": 3, "kind": "answer", "payload": ["for_card_seq": 2, "text": "No"] as Record])
            events.append(check(4, proposal ? cause : ask))
        }
        return ["id": "visit", "job_id": "job", "status": proposal ? "concluded" : "active", "events": events]
    }

    @MainActor func testRejectionRequiresItsOwnReasonAndPreservesProposalFeedback() async throws {
        let work = try ServiceStub().restore()
        let next = visit(4, proposal: true)
        try work.store("/jobs/job", job)
        try work.store(route.path, next)
        let target = try XCTUnwrap(proposalFeedback(next))
        XCTAssertThrowsError(try work.queueDecision(route, job, next, 4, false, older))
        var fields = older
        fields[StepDraft(4).rejection] = "Observed loose connection"
        let prior = unsentStepFields(fields, currentCard(next), target)
        XCTAssertEqual(
            Set(prior.flatMap(\.names)), Set(older.keys).subtracting([target.reason, target.note, "note"]))
        let row = try work.queueDecision(route, job, next, 4, false, fields)
        XCTAssertEqual(row.obj("body").str("reason"), "Observed loose connection")
        XCTAssertEqual(work.drafts[route.draft] as? [String: String], older)
    }

    @MainActor func testOldAndLegacyReasonsAreReviewableButNeverSentOnANewCheck() async throws {
        let service = ServiceStub()
        let work = try service.restore()
        let next = visit(4)
        try work.store("/jobs/job", job)
        try work.store(route.path, next)
        try work.saveDraft(route.draft, fields: older)
        let restored = try service.restore()
        var fields = try XCTUnwrap(restored.drafts[route.draft] as? [String: String])
        let earlier = unsentStepFields(fields, currentCard(next), nil)
        XCTAssertEqual(Set(earlier.flatMap(\.names)), Set(older.keys).subtracting(["note"]))
        let draft = StepDraft(4)
        XCTAssertNil(draft.report("skip", next, fields))
        XCTAssertNil(draft.report("feedback", next, fields))
        let stale = try XCTUnwrap(StepDraft(2).report("skip", visit(2), fields))
        XCTAssertThrowsError(try restored.queueStepReport(route, job, stale, fields))
        fields[draft.feedback] = "already_checked"
        let shown = try XCTUnwrap(draft.report("feedback", next, fields))
        var changed = fields
        changed[draft.details] = "New details"
        XCTAssertThrowsError(try restored.queueStepReport(route, job, shown, changed))
        try restored.store("/jobs/job", job.adding(["assigned_to": "other"]))
        XCTAssertThrowsError(try restored.queueStepReport(route, job, shown, fields))
        XCTAssertTrue(restored.queue.isEmpty)
        try restored.store("/jobs/job", job)
        let payload = try restored.queueStepReport(route, job, shown, fields).obj("body").obj("payload")
        XCTAssertEqual(payload.int("for_card_seq"), 4)
        XCTAssertTrue(payload.flag("request_alternative"))
        XCTAssertNil(payload["note"])
        XCTAssertEqual(restored.drafts[route.draft] as? [String: String], older)
    }

    @MainActor func testSafetyReportStopsGuidanceThroughRestartAndDiscard() async throws {
        for (kind, reason) in [("skip", "unsafe"), ("feedback", "unsafe_suggestion")] {
            let service = ServiceStub()
            let work = try service.restore()
            let check = visit(4)
            try work.store("/jobs/job", job)
            try work.store(route.path, check)
            var fields = older
            fields[kind + "-4"] = reason
            fields["why-4"] = "  Risk  "
            let report = try XCTUnwrap(StepDraft(4).report(kind, check, fields))
            let row = try work.queueStepReport(route, job, report, fields)
            let payload = row.obj("body").obj("payload")
            XCTAssertEqual(payload.str("note"), "Risk")
            if kind == "feedback" { XCTAssertEqual(payload.bool("request_alternative"), false) }
            XCTAssertNil(currentCard(work.displayVisit(check)))
            XCTAssertThrowsError(try work.queueStepReport(route, job, report, fields))
            try work.discard("visit")
            let restored = try service.restore()
            XCTAssertNil(currentCard(restored.displayVisit(check)))
            XCTAssertEqual(restored.drafts[route.draft] as? [String: String], older)
        }
    }
}
