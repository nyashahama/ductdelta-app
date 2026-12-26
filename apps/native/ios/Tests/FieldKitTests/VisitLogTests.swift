import XCTest

@testable import FieldKit

final class VisitLogTests: XCTestCase {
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
