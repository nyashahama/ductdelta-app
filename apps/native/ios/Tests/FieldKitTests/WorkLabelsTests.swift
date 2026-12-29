import XCTest

@testable import FieldKit

final class WorkLabelsTests: XCTestCase {
    private let zone = TimeZone(identifier: "America/New_York")!
    private let unit: Record = [
        "site_name": "Grove Bakery", "site_address": "32 Grove Street",
        "manufacturer_text": "Aero", "model_text": "AR-48", "serial": "A1452",
    ]

    private func job(_ id: String, _ opened: String = "2026-11-01T05:35:12Z") -> Record {
        ["id": id, "opened_at": opened, "external_ref": "WO-1050", "asset": unit]
    }

    func testDayContextExpandsOnlyAmbiguousCalls() {
        let first = job("one")
        let other = job("two").adding(["asset": unit.adding(["site_address": "99 Grove Street"])])
        let single = workLabels([first], zone)["one"]!
        XCTAssertEqual(dayContext(first, single), "AR-48 · S/N A1452")
        let pair = workLabels([first, other], zone)
        XCTAssertEqual(dayContext(first, pair["one"]), "32 Grove Street · Aero AR-48 · S/N A1452")
        let same = workLabels([first, job("two")], zone)
        XCTAssertTrue(dayContext(first, same["one"]).contains("01:35:12 · 1 of 2"))
    }

    func testDifferentOrderNumbersDoNotHideMatchingSitesOrSerialSuffixes() {
        func order(_ id: String, _ street: String, _ prefix: String, _ second: String) -> Record {
            let asset = unit.adding(["site_address": street, "serial": prefix + "-123456789012"])
            return job(id, "2026-11-01T05:35:" + second + "Z").adding(["external_ref": id, "asset": asset])
        }
        let first = order("WO-1050", "32 Grove Street", "XX", "10")
        let second = order("WO-1051", "32 Grove Street", "YY", "12")
        let third = order("WO-1052", "79 Grove Street", "XX", "12")
        let fourth = order("WO-1053", "32 Grove Street", "XX", "11")
        let labels = workLabels([first, second, third, fourth], zone)
        XCTAssertTrue(dayContext(first, labels[first.id]).contains("S/N XX-123456789012"))
        XCTAssertTrue(dayContext(second, labels[second.id]).contains("S/N YY-123456789012"))
        let spoken = dayContext(second, labels[second.id], spoken: true)
        XCTAssertTrue(spoken.contains("Serial number YY-123456789012"))
        XCTAssertTrue(spoken.contains("32 Grove Street"))
        XCTAssertTrue(labels[third.id]?.picker.contains("79 Grove Street") == true)
        XCTAssertEqual(labels[first.id]?.detail, "Opened 1 Nov 2026, 01:35:10")
        XCTAssertEqual(labels[second.id]?.detail, "")
        let active = dayContext(fourth, labels[fourth.id], includeAddress: false)
        XCTAssertEqual(active, "Aero AR-48 · S/N XX-123456789012 · Opened 1 Nov 2026, 01:35:11")
        XCTAssertEqual(dayContext(["asset": ["site_name": "East", "site_address": "A St"]], nil), "A St")
    }

    func testSearchSeparatesOpeningTimesFromCompletionTimes() {
        let first = job("one").adding(["status": "closed", "closed_at": "2026-11-04T20:31:58Z"])
        let second = job("two").adding(["status": "cancelled", "closed_at": "2026-11-04T20:31:59Z"])
        let current = job("today").adding(["status": "in_progress"])
        let labels = visitDates([first, second, current], zone)
        XCTAssertEqual(labels["one"], "Closed 4 Nov 2026, 15:31:58")
        XCTAssertEqual(labels["two"], "Cancelled 4 Nov 2026, 15:31:59")
        XCTAssertEqual(labels["today"], "Opened 1 Nov 2026, 01:35")
        XCTAssertEqual(visitDates([["id": "j", "status": "open"]], zone)["j"], "")
    }

    func testOnlyExpandMatchingPickerTitlesAndOnlyTimeMatchingUnits() {
        let first = job("a")
        XCTAssertEqual(workLabels([first], zone)["a"], WorkLabel(detail: "", picker: "WO-1050 · Grove Bakery"))
        let changed = ["serial": "A1453", "site_address": "Road 5", "model_text": "AR-60"]
        for (field, value) in changed {
            let other = job("b").adding(["asset": unit.adding([field: value])])
            let labels = workLabels([first, other], zone)
            XCTAssertEqual(labels["a"]?.detail, "")
            XCTAssertEqual(labels["a"]?.picker, "WO-1050 · Grove Bakery · 32 Grove Street · Aero AR-48 · S/N A1452")
            XCTAssertTrue(labels["b"]?.picker.contains(value) == true)
        }
    }

    func testScopeOpeningPrecisionAndNumberingToDisplayedTies() {
        let early = job("z").adding(["asset": unit.adding(["site_name": " grove  BAKERY "])])
        let jobs = [
            job("b", "2026-11-01T06:35:12.815Z"), job("a", "2026-11-01T06:35:12.815Z"),
            early, job("near", "2026-11-01T06:35:15Z"), job("far", "2026-11-01T06:36:10Z"),
        ]
        let labels = workLabels(jobs, zone)
        XCTAssertEqual(labels, workLabels(Array(jobs.reversed()), zone))
        XCTAssertEqual(labels["z"]?.detail, "Opened 1 Nov 2026, 01:35:12 · 1 of 3")
        XCTAssertEqual(labels["a"]?.detail, "Opened 1 Nov 2026, 01:35:12 · 2 of 3")
        XCTAssertTrue(labels["b"]?.picker.hasSuffix("Opened 1 Nov 2026, 01:35:12 · 3 of 3") == true)
        XCTAssertEqual(labels["near"]?.detail, "Opened 1 Nov 2026, 01:35:15")
        XCTAssertEqual(labels["far"]?.detail, "Opened 1 Nov 2026, 01:36")
    }

    func testHistoryUsesOpeningTimesWithinTheGivenCompletionGroup() {
        let first = job("a").adding(["closed_at": "2026-11-02T04:50:00Z"])
        let other = job("b", "2026-11-01T04:00:00Z").adding(["closed_at": "2026-11-01T22:15:00Z"])
        XCTAssertEqual(workLabels([first, other], zone)["b"]?.detail, "Opened 1 Nov 2026, 00:00")
        XCTAssertEqual(workLabels([first], zone)["a"]?.detail, "")
    }

    func testUnsentJobsDoNotInventAnOpeningTimeOrUseOldNestedDetails() {
        let draft: Record = ["id": "b", "asset": ["site_name": "Grove Bakery"], "details": ["asset": unit]]
        let labels = workLabels([draft, draft.adding(["id": "a"])], zone)
        XCTAssertEqual(labels["b"]?.picker, "Grove Bakery · Visit 2 of 2")
        XCTAssertEqual(labels["a"]?.detail, "Visit 1 of 2")
    }
}
