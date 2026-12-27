import XCTest

@testable import FieldKit

final class VisitLogTests: XCTestCase {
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
