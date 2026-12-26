import XCTest

@testable import FieldKit

final class VisitIndexTests: XCTestCase {
    let last: Record = ["id": "last", "job_id": "job", "status": "abandoned", "step_count": 1]
    let entry: Record = [
        "id": "last", "job_id": "job", "ended_at": "2026-11-01T06:30:10.900Z", "reason": "wrong_asset",
    ]

    func testRepeatedLocalTimeAndCurrentStepCount() throws {
        let first = entry.adding(["id": "first", "ended_at": "2026-11-01T05:30:10Z"])
        let mid = entry.adding(["id": "mid", "ended_at": "2026-11-01T01:30:10.001-05:00", "reason": "escalated"])
        let rows = [
            first, mid, entry, entry.adding(["job_id": "other", "id": "other"]), entry.adding(["id": "../wrong"]),
        ]
        let zone = try XCTUnwrap(TimeZone(identifier: "America/New_York"))
        let index = visitIndex("job", rows, last, zone)
        let latest = try XCTUnwrap(index.latest)
        XCTAssertEqual(latest.id, "last")
        XCTAssertTrue(latest.detail.contains("1 step ·"))
        XCTAssertTrue(latest.detail.contains("Wrong unit"))
        XCTAssertTrue(latest.detail.contains("01:30:10"))
        XCTAssertTrue(latest.detail.contains("3 of 3"))
        XCTAssertEqual(index.earlier.map(\.id), ["mid", "first"])
        XCTAssertTrue(index.earlier[0].detail.contains("2 of 3"))
        XCTAssertTrue(index.earlier[0].detail.contains("Contacted a lead"))
        XCTAssertTrue(index.earlier[1].detail.contains("1 of 3"))
        let flagged = [first, mid].map { $0.adding(["safety_reported": true]) }
        XCTAssertEqual(safetyLog(["id": "job", "ended_diagnoses": flagged])?.id, "mid")
    }

    func testNeverLabelAnActiveVisitAsEndedOrShowAServerIdentifier() {
        let unknown = entry.adding(["reason": "unsafe_server_value", "ended_at": "garbage"])
        let active = last.adding(["status": "active"])
        let live = visitIndex("job", [entry], active, .gmt)
        XCTAssertNil(live.latest)
        XCTAssertTrue(live.earlier.isEmpty)
        let old = visitIndex("job", [unknown], [:], .gmt)
        XCTAssertEqual(old.earlier.first?.detail, "Diagnosis ended")
        XCTAssertEqual(
            visitIndex("job", [], last.adding(["step_count": 0]), .gmt).latest?.detail, "Diagnosis ended · 0 steps")
        XCTAssertEqual(
            visitIndex("job", [entry], [:], .gmt).earlier.first?.detail, "Wrong unit · 1 Nov 2026 · 06:30")
    }
}
