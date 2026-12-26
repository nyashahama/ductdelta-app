import XCTest

@testable import FieldKit

final class DraftChoiceTests: XCTestCase {
    private let zone = TimeZone(identifier: "America/New_York")!
    private func job(_ route: Route, _ serial: String, _ seconds: String) -> Record {
        [
            "id": route.id, "version": 2, "assigned_to": "tech", "status": "open", "asset_id": route.context,
            "asset": [
                "id": route.context, "site_name": "Grove Bakery", "site_address": "Private road", "serial": serial,
            ],
            "opened_at": "2026-04-29T13:12:" + seconds + "Z",
        ]
    }

    @MainActor func testMatchBySiteThenSerialThenLocalOpeningTime() async throws {
        let work = try ServiceStub().restore()
        let a = Route(.repair, uuid7(), uuid7(), 2)
        let b = Route(.repair, uuid7(), uuid7(), 2)
        let c = Route(.repair, uuid7(), b.context, 2)
        for (route, serial, seconds) in [(a, "B12", "21"), (b, "B13", "20"), (c, "B13", "22")] {
            try work.store(route.path, job(route, serial, seconds))
            try work.saveDraft(route.draft, fields: ["root_cause": "Private"])
        }
        let choices = work.draftChoices(zone)
        XCTAssertEqual(choices[a.draft]?.detail, "Grove Bakery\nS/N B12")
        XCTAssertEqual(choices[b.draft]?.detail, "Grove Bakery\nS/N B13\nOpened 29 Apr 2026, 09:12:20")
        XCTAssertEqual(choices[c.draft]?.detail, "Grove Bakery\nS/N B13\nOpened 29 Apr 2026, 09:12:22")
        XCTAssertEqual(choices[c.draft]?.route, c)
    }

    @MainActor func testUnitChangeAndReassignmentHideBothLabels() async throws {
        let work = try ServiceStub().restore()
        let route = Route(.repair, uuid7(), uuid7(), 2)
        try work.saveDraft(route.draft, fields: ["root_cause": "Private"])
        try work.store(route.path, job(route, "B12", "12"))
        let replacement = Route(.repair, route.id, uuid7(), 3)
        try work.store(route.path, job(replacement, "B13", "12").adding(["version": 3]))
        XCTAssertEqual(work.draftChoices(zone)[route.draft]?.detail, "Unit changed")
        try work.store(route.path, job(replacement, "B13", "12").adding(["version": 4, "assigned_to": "other"]))
        XCTAssertEqual(work.draftChoices(zone)[route.draft]?.detail, "Check job")
    }

    @MainActor func testMalformedEntriesCannotNavigateOrHideValidWork() async throws {
        let work = try ServiceStub().restore()
        let bad = [
            Route(.visit, "../help", uuid7()).draft, Route(.reading, uuid7(), uuid7(), 0).draft, "Day|||0",
            "unknown",
        ]
        for key in bad { try work.saveDraft(key, fields: ["reading": "11", "unit": "V"]) }
        let form = Route(.new)
        try work.saveDraft(form.draft, fields: ["fault": "Private", "site": "New location", "address": "Private"])
        let choices = work.draftChoices(zone)
        for key in bad {
            XCTAssertNotNil(choices[key])
            XCTAssertNil(choices[key]?.route)
        }
        XCTAssertEqual(choices[form.draft]?.detail, "New location")
        XCTAssertEqual(choices[form.draft]?.route, form)
    }
}
