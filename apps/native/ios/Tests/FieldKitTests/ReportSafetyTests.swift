import XCTest

@testable import FieldKit

final class ReportSafetyTests: XCTestCase {
    func testCorrectedReadingPreservesBothChecksButRetiresUndo() {
        let draft = [
            "_evidence": "original", "result": "restored", "restored": "Ran two cycles",
            "unverified": "No power on arrival", "after": "", "previousAfter": "48.5", "notes": "Filter dirty",
        ]
        let reviewed = reviewRepair(draft, "corrected", false)
        XCTAssertNil(reviewed["result"])
        XCTAssertNil(reviewed["previousAfter"])
        for key in ["restored", "unverified", "notes"] { XCTAssertEqual(reviewed[key], draft[key]) }
        XCTAssertEqual(reviewRepair(reviewed, "corrected", false), reviewed)
    }

    func testSafetyStopAfterCorrectionStillWithholdsDisputedSuggestion() {
        let draft = [
            "_evidence": "original", "proposal": "Fan motor", "accepted": "yes", "root_cause": "Fan motor",
            "action": "Replace motor", "parts": "1", "part0": "M-1", "qty0": "1", "notes": "Fan stalled",
        ]
        let corrected = reviewRepair(draft, "corrected", false)
        let stopped = reviewRepair(corrected, "held", true)
        for key in ["root_cause", "action", "part0", "qty0", "accepted", "result"] {
            XCTAssertNil(stopped[key], key)
        }
        XCTAssertEqual(stopped["notes"], draft["notes"])
        XCTAssertNotNil(stopped["_original"])
        XCTAssertEqual(stopped["_original"], corrected["_original"])
    }

    private var proposal: Record {
        let citation: Record = ["source": "page", "id": "page", "claim": "Fan motor", "verified": true]
        let conclusion: Record = ["cause": "Fan motor", "action": "Replace motor", "confidence": 0.8]
        let card: Record = [
            "kind": "conclude", "title": "Motor fault", "instruction": "Review the motor",
            "citations": [citation], "conclusion": conclusion,
        ]
        let payload: Record = [
            "step_number": 1, "for_seq": 1, "card": card,
            "validation": ["evidence_reviewed": true, "unverified_claims": false, "escalation": false],
        ]
        let events: [Record] = [
            ["seq": 1, "kind": "symptom", "payload": ["text": "Fan stalled"]],
            ["seq": 2, "kind": "step_card", "payload": payload],
        ]
        return ["id": "visit", "job_id": "job", "status": "concluded", "step_count": 1, "events": events]
    }

    private var accepted: Record {
        let decision: Record = ["seq": 3, "kind": "conclusion_accepted", "payload": ["card_seq": 2]]
        return proposal.adding(["events": proposal.rows("events") + [decision]])
    }

    func testMergingQueuedNotesCannotHideAGapOrReviveAnEarlierInstruction() {
        let note = event("visit", "note", ["text": "Keep this note"])
        let raw: [Any] = proposal.rows("events") + ["missing"]
        let damaged = proposal.adding(["events": raw])
        XCTAssertNil(currentCard(damaged))
        XCTAssertNil(currentCard(sessionView(damaged, [])))
        XCTAssertNil(currentCard(sessionView(damaged, [note])))
        let acceptance: Record = ["seq": 4, "kind": "conclusion_accepted", "payload": ["card_seq": 2]]
        let broken = proposal.adding(["events": raw + [acceptance]])
        XCTAssertNil(acceptedCause(broken))
        XCTAssertNil(acceptedCause(sessionView(broken, [note])))
        let stop: Record = ["seq": 5, "kind": "skip", "payload": ["reason": "unsafe"]]
        let merged = sessionView(proposal.adding(["events": raw + [acceptance, stop]]), [note])
        XCTAssertTrue(merged.rows("events").contains(where: safetyStop))
        XCTAssertEqual(merged.rows("events").last?.obj("payload").str("text"), "Keep this note")
    }

    func testReportOnlyComparesAnOrderedReadingAndItsLaterCorrection() {
        let specs = [
            "degF": UnitSpec(label: "°F", dimension: "temperature", normal: [0, 130], hard: [-459, 2000])
        ]
        var events = proposal.rows("events")
        var payload = events[1].obj("payload")
        var card = payload.obj("card")
        card["kind"] = "test"
        card["conclusion"] = nil
        card["expected"] = ["unit": "degF", "value": 55]
        payload["card"] = card
        events[1]["payload"] = payload
        func measurement(_ value: Double) -> Record {
            ["for_card_seq": 2, "quantity": ["unit": "degF", "value": value]]
        }
        let reading: Record = ["seq": 4, "kind": "reading", "payload": measurement(72)]
        let replacement: Record = ["corrects_seq": 4, "replacement": measurement(74)]
        let correction: Record = ["seq": 5, "kind": "correction", "payload": replacement]
        func evidence(_ tail: [Record]) -> Double? {
            repairReading(proposal.adding(["events": events + tail]), specs)?.before
        }
        XCTAssertEqual(evidence([reading]), 72)
        XCTAssertEqual(evidence([reading, correction]), 74)
        XCTAssertNil(evidence([correction.adding(["seq": 3]), reading]))
        XCTAssertNil(evidence([reading, correction.adding(["seq": 4])]))
        XCTAssertNil(evidence([reading, [:]]))
    }

    func testExhaustedSequenceKeepsPendingTextButCannotSupplyAnInstruction() {
        let last: Record = ["seq": Int.max, "kind": "note"]
        let full = proposal.adding(["events": proposal.rows("events") + [last]])
        let note = event("visit", "note", ["text": "Retain observation"])
        let merged = sessionView(full, [note])
        XCTAssertEqual(merged.rows("events").last?.int("seq"), 0)
        XCTAssertEqual(merged.rows("events").last?.obj("payload").str("text"), "Retain observation")
        XCTAssertNil(currentCard(merged))
    }

    func testDecisionHasToFollowTheCardAndAllTheEvidence() {
        for seq: Any in [0, 1, 2, 2.5, "3"] {
            let row: Record = ["seq": seq, "kind": "conclusion_accepted", "payload": ["card_seq": 2]]
            XCTAssertNil(acceptedCause(proposal.adding(["events": proposal.rows("events") + [row]])))
        }
    }

    func testOnlyAnExplicitQueuedAcceptanceOfThisCardCanSupplyTheCause() {
        func queued(_ seq: Int, _ decision: String) -> Record {
            change(
                "visit", "/sessions/visit/conclusion", ["event_id": uuid7(), "card_seq": seq, "decision": decision])
        }
        let accept = queued(2, "accept")
        XCTAssertNil(acceptedCause(proposal))
        XCTAssertEqual(acceptedCause(sessionView(proposal, [accept])), "Fan motor")
        XCTAssertNil(acceptedCause(sessionView(proposal, [queued(1, "accept")])))
        XCTAssertNil(acceptedCause(sessionView(proposal, [queued(2, "reject")])))
        XCTAssertNil(acceptedCause(sessionView(proposal, [accept.adding(["status": 409, "error": "Changed"])])))
    }

    func testFeedbackOnlyWithdrawsAcceptanceForAnAlternativeOrSafetyStop() {
        func feedback(_ reason: String, _ alternative: Bool) -> Record {
            let payload: Record = ["for_card_seq": 2, "reason": reason, "request_alternative": alternative]
            return sessionView(accepted, [event("visit", "feedback", payload)])
        }
        XCTAssertEqual(acceptedCause(accepted), "Fan motor")
        XCTAssertEqual(acceptedCause(feedback("other", false)), "Fan motor")
        XCTAssertNil(acceptedCause(feedback("other", true)))
        XCTAssertNil(acceptedCause(feedback("unsafe_suggestion", false)))
    }

    @MainActor func testNewProposalWithSameCauseRequiresFreshReportDecision() async throws {
        let model = FieldModel(workspace: try ServiceStub().restore(), specs: [:])
        model.results = accepted
        let draft = [
            "_evidence": model.evidenceKey, "proposal": "Fan motor", "accepted": "yes", "result": "restored",
        ]
        var events = accepted.rows("events")
        events.append([
            "seq": 4, "kind": "conclusion_rejected",
            "payload": ["card_seq": 2, "reason": "Review again"] as Record,
        ])
        let updated = events[1].obj("payload").adding(["step_number": 2, "for_seq": 4])
        events.append(["seq": 5, "kind": "step_card", "payload": updated])
        events.append(["seq": 6, "kind": "conclusion_accepted", "payload": ["card_seq": 5]])
        model.results = accepted.adding(["events": events, "step_count": 2])
        XCTAssertEqual(acceptedCause(model.results), "Fan motor")
        let reviewed = reviewRepair(draft, model.evidenceKey, false)
        XCTAssertNil(reviewed["result"])
        XCTAssertNil(reviewed["accepted"])
    }

    @MainActor func testLegacyCheckIsStillAvailableToTheEditorWithoutSelectingAResult() async throws {
        let model = FieldModel(workspace: try ServiceStub().restore(), specs: [:])
        model.prefill([
            "root_cause": "Fuse", "action": "Replaced fuse", "notes": "Verification: Fan started\nPrivate",
        ])
        XCTAssertTrue(model.field("result").isEmpty)
        XCTAssertEqual(model.field("notes"), "Private")
        XCTAssertTrue(model.fields.values.contains("Fan started"))
    }

    @MainActor func testChangingResultCannotReuseTheReasonWithDifferentCaseOrSpacing() async throws {
        let model = FieldModel(workspace: try ServiceStub().restore(), specs: [:])
        model.record = [
            "root_cause": "Fuse", "action": "Replaced fuse", "service_result": "unverified",
            "notes": "Verification: Site locked\nPrivate",
        ]
        model.prefill(model.record)
        model.set("result", "restored")
        model.set("restored", "SITE   locked")
        XCTAssertThrowsError(try model.reportBody(edit: true))
        model.set("restored", "Fan started")
        XCTAssertEqual(try model.reportBody(edit: true).str("notes"), "Verification: Fan started\nPrivate")
    }

    @MainActor func testTextEditPreservesRepeatedCodesInOrder() async throws {
        let model = FieldModel(workspace: try ServiceStub().restore(), specs: [:])
        let codes = ["E1", "E2", "E1"]
        model.record = [
            "root_cause": "Fuse", "action": "Replaced fuse", "service_result": "restored",
            "notes": "Verification: Fan started", "fault_codes": codes,
        ]
        model.prefill(model.record)
        model.set("notes", "Checked panel")
        XCTAssertEqual(try model.reportBody(edit: true).strings("fault_codes"), codes)
    }

    @MainActor func testAbandonedDiagnosisCannotSupplyAManualReportsSymptom() async throws {
        let model = FieldModel(workspace: try ServiceStub().restore(), specs: [:])
        model.record = ["id": "job", "session": ["id": "visit", "job_id": "job", "status": "abandoned"]]
        model.fields = [
            "root_cause": "Fuse", "action": "Replaced fuse", "result": "restored", "restored": "Fan started",
        ]
        XCTAssertThrowsError(try model.reportBody(edit: false))
        model.set("symptom", "Fan stalled")
        let manual = try model.reportBody(edit: false)
        XCTAssertEqual(manual.str("symptom"), "Fan stalled")
        XCTAssertEqual(manual.bool("accepted_brain_conclusion"), false)
    }

    @MainActor func testReportIncludesLastTypedCodeWithoutAddingIt() throws {
        let model = FieldModel(workspace: try ServiceStub().restore(), specs: [:])
        model.record = ["id": "job", "reported_fault": "Airflow"]
        model.fields = [
            "root_cause": "Filter", "action": "Installed", "result": "restored", "restored": "Fan started",
            "codes": "Old, OLD", "pendingCode": "e7",
        ]
        XCTAssertEqual(try model.reportBody(edit: false).strings("fault_codes"), ["OLD", "OLD", "E7"])
        model.set("pendingCode", String(repeating: "ß", count: 21))
        XCTAssertThrowsError(try model.reportBody(edit: false))
        XCTAssertEqual(model.focusRequest, "pendingCode")
    }

    @MainActor func testSaveHighlightsSubmittedRowsUntilFixed() throws {
        let model = FieldModel(workspace: try ServiceStub().restore(), specs: [:])
        model.record = ["id": "job", "reported_fault": "Airflow"]
        model.fields = [
            "root_cause": "Filter", "action": "Installed", "result": "restored", "restored": "Fan started",
            "parts": "1", "part0": "A", "qty0": "", "gas": "1", "type0": "R410A", "charged0": "0",
            "recovered0": "0",
        ]
        XCTAssertThrowsError(try model.reportBody(edit: false))
        XCTAssertEqual(model.reportWarnings.map(\.field), ["qty0", "charged0"])
        model.set("qty0", "0,5")
        XCTAssertEqual(model.reportWarnings.map(\.field), ["charged0"])
        for (key, value) in SupplyRows(model.fields).addPart() { model.set(key, value) }
        model.set("recovered0", "0.25")
        XCTAssertTrue(model.reportWarnings.isEmpty)
        XCTAssertThrowsError(try model.reportBody(edit: false))
        XCTAssertEqual(model.reportWarnings.map(\.field), ["part1"])
        model.set("removePart1", "yes")
        XCTAssertTrue(model.reportWarnings.isEmpty)
        let report = try model.reportBody(edit: false)
        XCTAssertEqual(report.rows("parts_used").count, 1)
        XCTAssertEqual(report.rows("refrigerant").count, 1)
    }

    @MainActor func testCloseChecksPartAndRefrigerantCountsAfterRemovals() async throws {
        let model = FieldModel(workspace: try ServiceStub().restore(), specs: [:])
        model.record = ["id": "job", "reported_fault": "Fan stalled"]
        model.fields = [
            "root_cause": "Fuse", "action": "Replaced fuse", "result": "restored", "restored": "Fan started",
            "parts": "31", "gas": "6", "removeGas0": "yes",
        ]
        for i in 0..<31 {
            model.set("part\(i)", "P-\(i)")
            model.set("qty\(i)", "1,25")
        }
        for i in 0..<6 {
            model.set("type\(i)", "R-410A")
            model.set("charged\(i)", "0.25")
            model.set("recovered\(i)", "0")
        }
        XCTAssertThrowsError(try model.reportBody(edit: false))
        model.set("removePart0", "yes")
        let valid = try model.reportBody(edit: false)
        XCTAssertEqual(valid.rows("parts_used").count, 30)
        XCTAssertEqual(valid.rows("refrigerant").count, 5)
        model.set("removeGas0", "")
        XCTAssertThrowsError(try model.reportBody(edit: false))
    }

    @MainActor func testDecisionOpensFromLocalEvidenceWhileTheSendContinues() async throws {
        let api = ServiceStub()
        let work = try api.restore()
        let job: Record = [
            "id": "job", "status": "in_progress", "assigned_to": "tech", "version": 3,
            "asset_id": "unit", "asset": ["id": "unit"], "session": proposal,
        ]
        try work.store("/jobs/job", job)
        try work.store("/sessions/visit", proposal)
        let route = Route(.visit, "visit", "job")
        let row = try work.queueDecision(route, job, proposal, 2, true, ["note": "Keep this note"])
        XCTAssertEqual(work.drafts.obj(route.draft).str("note"), "Keep this note")
        XCTAssertThrowsError(try work.queueDecision(route, job, proposal, 2, true, [:]))
        // Hold the refusal until the repair is open, independent of scheduler load.
        let started = expectation(description: "Sending diagnosis decision")
        let release = AsyncStream<Void>.makeStream()
        defer { release.continuation.finish() }
        var sent = false
        let done = AsyncStream<Void>.makeStream()
        api.request = { path, _ in
            XCTAssertEqual(path, "/sync")
            started.fulfill()
            for await _ in release.stream {}
            sent = true
            return ["results": [["id": row.id, "status": 409] as Record]]
        }
        try await work.sendDecision(limitMs: 5) { done.continuation.finish() }
        await fulfillment(of: [started], timeout: 3)
        XCTAssertFalse(sent)
        let decision = try work.currentDecision(route, job)
        XCTAssertEqual(acceptedCause(decision.visit), "Fan motor")
        XCTAssertNil(decision.visit["action"])
        let model = FieldModel(workspace: work, specs: [:])
        model.signedIn = true
        try await model.open(decision.target, review: decision)
        model.set("action", "Replaced fuse")
        model.set("notes", "Customer requested a call")
        model.set("result", "restored")
        model.set("restored", "Ran two cycles")
        release.continuation.finish()
        for await _ in done.stream {}
        XCTAssertTrue(sent)
        XCTAssertEqual(work.queue.first?.int("status"), 409)
        XCTAssertNil(acceptedCause(try work.currentDecision(route, job).visit))
        do {
            try await model.closeOut()
            XCTFail("Close cannot follow a refused decision")
        } catch {}
        XCTAssertEqual(work.queue.map(\.id), [row.id])
        XCTAssertEqual(model.route, decision.target)
        XCTAssertNil(acceptedCause(model.results))
        XCTAssertTrue(model.field("accepted").isEmpty)
        XCTAssertTrue(model.field("result").isEmpty)
        XCTAssertEqual(model.field("restored"), "Ran two cycles")
        XCTAssertEqual(model.field("action"), "Replaced fuse")
        XCTAssertEqual(work.drafts.obj(decision.target.draft).str("notes"), "Customer requested a call")
        model.set("result", "restored")
        do {
            try await model.closeOut()
            XCTFail("The refusal needs a decision in Sync first")
        } catch {}
        XCTAssertEqual(work.queue.map(\.id), [row.id])
    }

    @MainActor func testReadOnlyVisitsCarryLocalSafetyHoldsWithoutUnsentAnswers() async throws {
        let api = ServiceStub()
        let work = try api.restore()
        let flag = event(
            "visit", "feedback", ["for_card_seq": 2, "reason": "unsafe_suggestion", "request_alternative": false])
        try work.enqueue([flag])
        try work.discard("visit")
        let restored = try api.restore()
        try restored.enqueue([event("visit", "note", ["text": "Unsent observation"])])
        let held = restored.displayVisit(accepted, readOnly: true)
        XCTAssertNil(acceptedCause(held))
        XCTAssertTrue(held.rows("events").contains(where: safetyStop))
        XCTAssertFalse(held.rows("events").contains(where: { $0.flag("pending") }))
    }

    @MainActor func testFollowUpReadingChangesRetainTextButRequireANewDecision() async throws {
        let work = try ServiceStub().restore()
        let model = FieldModel(workspace: work, specs: [:])
        let job: Record = [
            "id": "job", "status": "in_progress", "assigned_to": "tech", "version": 3,
            "asset_id": "unit", "asset": ["id": "unit"], "session": proposal,
        ]
        try await model.open(Route(.repair, "job", "unit", 3), review: RepairStart(job: job, visit: accepted))
        model.set("after", "22")
        model.set("result", "restored")
        model.set("confirmAfter", "22")
        model.set("restored", "Checked airflow")
        model.set("unverified", "Breaker locked")
        model.set("after", "22")
        XCTAssertEqual(model.field("result"), "restored")
        for input in ["23", "", "22"] {
            model.set("result", "restored")
            model.set("after", input)
            XCTAssertTrue(model.field("result").isEmpty)
            XCTAssertTrue(model.field("confirmAfter").isEmpty)
            XCTAssertEqual(model.field("restored"), "Checked airflow")
            XCTAssertEqual(model.field("unverified"), "Breaker locked")
        }
    }

    @MainActor func testAcceptingDoesNotReplaceWorkOrContactTheDraftGenerator() async throws {
        let api = ServiceStub()
        let work = try api.restore()
        let job: Record = [
            "id": "job", "status": "in_progress", "assigned_to": "tech", "version": 3,
            "asset_id": "unit", "asset": ["id": "unit"], "session": proposal,
        ]
        let route = Route(.repair, "job", "unit", 3)
        let model = FieldModel(workspace: work, specs: [:])
        api.request = { _, _ in
            XCTFail("Opening a reviewed cause must not need another request")
            return [:]
        }
        try await model.open(route, review: RepairStart(job: job, visit: accepted))
        XCTAssertEqual(model.field("root_cause"), "Fan motor")
        for name in ["parts", "gas", "action", "notes", "result", "restored", "after", "codes"] {
            XCTAssertEqual(model.field(name), "")
        }
        try work.saveDraft(route.draft, fields: ["_evidence": model.evidenceKey, "action": "My own work"])
        try await model.open(route, review: RepairStart(job: job, visit: accepted))
        XCTAssertEqual(model.field("action"), "My own work")
        XCTAssertTrue(model.field("root_cause").isEmpty)
        try work.store("/jobs/job", job.adding(["assigned_to": "other"]))
        try work.store("/sessions/visit", proposal)
        XCTAssertThrowsError(try work.queueDecision(Route(.visit, "visit", "job"), job, proposal, 2, true, [:]))
    }
}
