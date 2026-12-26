import XCTest

@testable import FieldKit

final class QueueLabelTests: XCTestCase {
    @MainActor func testIdentifySimilarChangesWithoutExposingTheAddressOrPrivateText() async throws {
        let work = try ServiceStub().restore()
        let zone = TimeZone(identifier: "America/Chicago")!
        let job: Record = [
            "id": "job", "status": "in_progress", "assigned_to": "tech", "version": 2, "asset_id": "unit",
            "asset": ["id": "unit", "site_name": "Grove Bakery", "serial": "A14", "site_address": "Hidden"],
            "session": ["id": "v", "job_id": "job", "status": "active"],
        ]
        try work.store("/jobs/job", job)
        func note(_ stamp: String) -> Record {
            let row = event("v", "note", ["text": "Private"])
            return row.adding(["body": row.obj("body").adding(["client_created_at": stamp])])
        }
        let first = note("2026-07-01T12:01:02Z")
        let second = note("2026-07-01T12:01:02Z")
        let later = note("2026-07-01T12:01:04Z")
        try work.enqueue([first, second, later])
        let labels = work.queueLabels(zone)
        XCTAssertEqual(labels[first.id]?.assignment, "Grove Bakery · S/N A14")
        XCTAssertEqual(labels[first.id]?.saved, "Saved 1 Jul 2026 · 07:01:02 CDT · 1 of 2")
        XCTAssertEqual(labels[second.id]?.saved, "Saved 1 Jul 2026 · 07:01:02 CDT · 2 of 2")
        XCTAssertEqual(labels[later.id]?.saved, "Saved 1 Jul 2026 · 07:01:04 CDT")
        try work.store("/jobs/job", job.adding(["assigned_to": "other", "version": 3]))
        XCTAssertEqual(work.queueLabels(zone)[first.id]?.assignment, "")
        let duplicate = job.adding([
            "id": "different", "session": ["id": "v", "job_id": "different", "status": "active"],
        ])
        try work.store("/jobs/job", job.adding(["version": 4]))
        try work.store("/jobs/different", duplicate)
        XCTAssertEqual(work.queueLabels(zone)[second.id]?.assignment, "")
    }

    func testVoiceLabelsRoundAtASecondAndSuppressImpossibleLengths() {
        XCTAssertEqual(voiceTitle(["duration_ms": 670]), "Voice note · Under 1 s")
        XCTAssertEqual(voiceTitle(["duration_ms": 59500, "for_card_seq": 2]), "Voice answer · 1:00")
        XCTAssertEqual(voiceTitle(["duration_ms": 120000]), "Voice note · 2:00")
        for invalid: Record in [
            [:], ["duration_ms": 0], ["duration_ms": -1], ["duration_ms": 120001], ["duration_ms": "23000"],
        ] {
            XCTAssertEqual(voiceTitle(invalid), "Voice note")
        }
    }
}
