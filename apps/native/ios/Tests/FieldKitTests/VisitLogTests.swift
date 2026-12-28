import XCTest

@testable import FieldKit

final class VisitLogTests: XCTestCase {
    func testOnlyTheMatchingSafetyReportCanDescribeTheStop() {
        let local: Record = [
            "kind": "local_safety_stop", "payload": ["validation": ["technician_stopped": true]],
        ]
        let visit: Record = ["id": "v", "events": [local]]
        let change = event("v", "feedback", ["for_card_seq": 2, "reason": "unsafe_suggestion"])
        let waiting = change.obj("body").adding(["pending": true])
        let other = event("elsewhere", "skip", ["for_card_seq": 2, "reason": "unsafe"])
        let normal = event("v", "note", ["text": "unsafe_suggestion"])
        let noise = [other, normal, change.adding(["resource_id": "another"]), other.adding(["resource_id": "v"])]
        let held = "This phone kept the stop. Delivery is unconfirmed."
        XCTAssertEqual(VisitDelivery(visit, noise).safety, held)
        XCTAssertEqual(VisitDelivery(visit.adding(["events": [waiting]]), []).safety, held)
        let sent = change.adding(["awaiting_confirmation": true])
        for (queued, status, warning) in [
            (change, "Waiting to send", "Safety report waiting to send."),
            (sent, "Awaiting confirmation", "Safety report awaiting confirmation."),
            (sent.adding(["error": "Rejected"]), "Needs attention", "Review the safety report in Sync."),
        ] {
            let delivery = VisitDelivery(visit, noise + [queued])
            XCTAssertEqual(delivery.status(waiting), status)
            XCTAssertEqual(delivery.safety, warning)
            XCTAssertNil(delivery.status(change.obj("body")))
        }
        let recorded = visit.adding(["events": [change.obj("body")]])
        XCTAssertEqual(VisitDelivery(recorded, noise).safety, "Safety report recorded on this visit.")
    }

    func testADeviceSafetyHoldIsNotAnotherServerEntryOrAPageBreak() {
        let note: Record = ["id": "n", "kind": "note", "seq": 1]
        let hold: Record = [
            "kind": "local_safety_stop", "seq": 2, "payload": ["validation": ["technician_stopped": true]],
        ]
        XCTAssertTrue(safetyStop(hold))
        let log = VisitLog([note, hold], limit: 1)
        XCTAssertEqual(log.indices, [0])
        XCTAssertEqual(log.remaining, 0)
        XCTAssertFalse(VisitStrings.safetyStop.contains("reported"))
        XCTAssertFalse(ReportStrings.safetyConcern.contains("reported"))
    }

    func testLogSeparatesReasonCodesFromTheTechniciansOwnWords() {
        let note = "AHU_2 is LOCKED.\nCall Jo before trying again."
        for (kind, reason, label) in [
            ("skip", "no_access", "Can’t reach it"),
            ("feedback", "inaccurate_citation", "Source does not say that"),
            ("abandoned", "idle_timeout", "Ended after 7 days without activity"),
        ] {
            let row: Record = ["kind": kind, "payload": ["reason": reason, "note": note]]
            let entry = VisitLogEntry(row, specs: [:])
            XCTAssertEqual(entry.text, label)
            XCTAssertEqual(entry.note, note)
        }
        let rejection: Record = ["kind": "conclusion_rejected", "payload": ["reason": note]]
        XCTAssertEqual(VisitLogEntry(rejection, specs: [:]).text, note)
    }

    func testVisitLogUsesOnlySupportedContentForTheEvent() {
        let hidden: Record = ["text": "Provider diagnostic", "reason": "secret", "note": "Token", "key": "file"]
        for kind in ["unknown", "error", "superseded_card", "step_card", "audio", "skip", "feedback"] {
            let entry = VisitLogEntry(["kind": kind, "payload": hidden], specs: [:])
            XCTAssertTrue(entry.text.isEmpty)
            XCTAssertEqual(entry.note, ["skip", "feedback"].contains(kind) ? "Token" : "")
        }
        let correction = hidden.adding(["replacement": ["quantity": ["value": 54, "unit": "V"] as Record]])
        XCTAssertEqual(
            VisitLogEntry(["kind": "correction", "payload": correction], specs: [:]).text, "54 V")
    }

    func testEveryReasonPickerHasDistinctLabelsAndKeepsTheOriginalCodes() {
        for codes in [StepDraft.skips, StepDraft.reasons, ProposalFeedback.reasons] {
            let labels = codes.map { VisitStrings.reason($0) }
            XCTAssertEqual(Set(labels).count, codes.count)
            XCTAssertFalse(labels.contains(""))
        }
        let draft = StepDraft(6)
        let saved = unsentStepFields([draft.skip: "no_tool", draft.rejection: "Check RTU_2"], nil, nil)
        XCTAssertEqual(saved.first?.text, "Skip · Don’t have the tool\nReason for rejecting · Check RTU_2")
    }

    func testReadOnlyHeaderDistinguishesEndingADiagnosisFromClosingAVisit() {
        XCTAssertEqual(visitRecordLabel("active"), "Diagnosis active · Read only")
        XCTAssertEqual(visitRecordLabel("abandoned"), "Diagnosis ended · Read only")
        XCTAssertEqual(visitRecordLabel("concluded"), "Diagnosis concluded · Read only")
        XCTAssertEqual(visitRecordLabel("closed"), "Visit closed · Read only")
        XCTAssertEqual(visitRecordLabel("unknown"), "Read only")
        XCTAssertEqual(visitRecordLabel("active", evidence: true), "Latest synced evidence · Read only")
    }

    func testAnActiveLogMayNameTheLinkedUnitButNeverFillAnEndedSnapshot() {
        let visit: Record = ["id": "v", "job_id": "j", "status": "active"]
        let job: Record = [
            "id": "j", "status": "in_progress", "session": visit, "asset_id": "now", "assigned_to": "tech",
            "asset": ["id": "now", "model_text": "AR-48", "serial": "A1452"],
        ]
        let missing = "Original equipment details unavailable."
        XCTAssertEqual(LogEquipment(visit, job, "tech").label, "Current unit · AR-48 · A1452")
        XCTAssertEqual(LogEquipment(visit, job, "other").label, missing)
        XCTAssertEqual(LogEquipment(visit.adding(["status": "abandoned"]), job, "tech").label, missing)
        XCTAssertEqual(LogEquipment(visit.adding(["status": "closed"]), job, "tech").label, missing)
        XCTAssertEqual(LogEquipment(visit.adding(["id": "old"]), job, "tech").label, missing)
        XCTAssertEqual(LogEquipment(visit, job.adding(["asset_id": "new"]), "tech").label, missing)
        let original: Record = ["id": "older", "model_text": "B7", "serial": "XY-4"]
        let ended = visit.adding(["equipment_at_start": original, "status": "abandoned"])
        let past = LogEquipment(ended, job, "tech")
        XCTAssertEqual(past.label, "At diagnosis · B7 · XY-4")
        XCTAssertTrue(past.changed)
        XCTAssertFalse(LogEquipment(ended, job.adding(["id": "elsewhere"]), "tech").changed)
    }

    func testOlderEntriesAppendWithoutCountingTranscriptsOrRenumberingPhotos() {
        var events: [Record] = [
            ["id": "a", "seq": 1, "kind": "photo"],
            ["seq": 2, "kind": "audio"],
            ["seq": 3, "kind": "transcript", "payload": ["audio_seq": 2, "text": "Fan noisy"] as Record],
        ]
        for seq in 4...26 { events.append(["seq": seq, "kind": "note"]) }
        events.append(["id": "b", "seq": 27, "kind": "photo"])
        let recent = VisitLog(events)
        XCTAssertEqual(recent.indices, Array((15...26).reversed()))
        XCTAssertEqual(recent.remaining, 14)
        XCTAssertEqual(photoGallery("visit", events, events[recent.indices[0]], 1, [])?.label, "Visit photo 2 of 2")
        let more = VisitLog(events, limit: 24)
        XCTAssertEqual(Array(more.indices.prefix(12)), recent.indices)
        XCTAssertEqual(more.remaining, 2)
        let all = VisitLog(events, limit: 36)
        XCTAssertEqual(all.indices, events.indices.reversed().filter { $0 != 2 })
        XCTAssertEqual(all.remaining, 0)
        XCTAssertEqual(all.transcripts[2], "Fan noisy")
    }

    func testShortVisitKeepsIssuePhotosAndLateTranscript() {
        let issue: Record = ["id": "s", "kind": "symptom", "payload": ["photo_keys": ["a", "b"]]]
        let events: [Record] = [issue, ["seq": 2, "kind": "step_card"]]
        XCTAssertEqual(VisitLog(events).indices, [1, 0])
        XCTAssertEqual(photoGallery("visit", events, issue, 1, [])?.label, "Issue photo 1 of 2")
        let audio: [Record] = [
            ["seq": 3, "kind": "audio"],
            ["kind": "transcript", "payload": ["audio_seq": 3, "text": "First"] as Record],
            ["kind": "transcript", "payload": ["audio_seq": 3, "text": "Duplicate"] as Record],
        ]
        let log = VisitLog(events + audio, limit: 1)
        XCTAssertEqual(log.indices, [2])
        XCTAssertEqual(log.transcripts[3], "First")
    }

    func testPageBoundaryKeepsAnAdjacentCheckAndCorrectedAnswerTogether() {
        let events: [Record] = [
            ["kind": "symptom", "seq": 1],
            ["kind": "step_card", "seq": 2],
            ["kind": "answer", "seq": 3, "payload": ["for_card_seq": 2]],
            ["kind": "correction", "seq": 4, "payload": ["corrects_seq": 3]],
        ]
        let log = VisitLog(events, limit: 1)
        XCTAssertEqual(log.indices, [3, 2, 1])
        XCTAssertEqual(log.remaining, 1)
    }

    func testSymptomPreviewKeepsWholeCodePointsAndCompactsParagraphs() {
        let prefix = String(repeating: "x", count: 94) + "🧰"
        XCTAssertEqual(visitSymptomPreview(prefix + "!"), prefix + "!")
        XCTAssertEqual(visitSymptomPreview(prefix + "!!"), prefix + "…")
        XCTAssertEqual(visitSymptomPreview("Warm\n\n  lobby"), "Warm lobby")
    }
}
