import XCTest

@testable import FieldKit

final class UnitMatchTests: XCTestCase {
    private let route = Route(.identify, uuid7(), "", 1)
    private var job: Record { ["id": route.id, "version": 1, "status": "open", "assigned_to": "tech"] }
    private let fields = ["manufacturer": "  North Air  ", "model": "RT-2", "serial": " aB+1 ", "mode": "new"]
    private let unit: Record = [
        "id": uuid7(), "version": 3, "site_id": uuid7(), "site_name": "Hall", "site_version": 2,
        "site_address": "123 Main", "manufacturer_text": "NORTH AIR", "model_text": "RT-1", "serial": "aB+1",
        "refrigerant": "R-410A", "voltage": "208 V", "nameplate_photo_key": "private",
    ]

    @MainActor func testReviewBeforeOneVersionedSelectionWithoutCreatingAUnitOrSite() async throws {
        let api = ServiceStub()
        let work = try api.restore()
        try work.store(route.path, job)
        try work.saveDraft(route.draft, fields: fields)
        api.request = { [self] path, _ in
            XCTAssertEqual(path, "/assets?manufacturer=North%20Air&serial=aB%2B1&limit=1")
            return ["items": [unit]]
        }
        let match = try await work.unitMatch(route, fields)
        let review = try XCTUnwrap(match)
        let asset = try XCTUnwrap(review.rows("items").first)
        XCTAssertTrue(review.flag("unit_match"))
        XCTAssertTrue(review.flag("model_changed"))
        XCTAssertFalse(review.flag("saved"))
        XCTAssertEqual(asset.str("site_address"), "123 Main")
        XCTAssertEqual(asset.str("voltage"), "208 V")
        XCTAssertEqual(asset.str("refrigerant"), "R-410A")
        XCTAssertNil(asset["nameplate_photo_key"])
        XCTAssertTrue(work.queue.isEmpty)
        XCTAssertEqual(work.drafts[route.draft] as? [String: String], fields)
        let link = try work.unitMatchSelection(route, fields, review, asset)
        XCTAssertEqual(link.str("path"), "/v1" + route.path)
        XCTAssertEqual(link.str("method"), "PATCH")
        XCTAssertEqual(link.str("if_match"), "\"1\"")
        XCTAssertEqual(link.obj("body") as? [String: String], ["asset_id": unit.id])
        XCTAssertEqual(link.obj("unit_preview").id, unit.id)
        try work.enqueue([link], draft: route.draft)
        XCTAssertThrowsError(try work.unitMatchSelection(route, fields, review, asset))
        XCTAssertEqual(work.queue.count, 1)
    }

    @MainActor func testExactIdentityAndAccountBeforeCachingAndNoLookupForMissingSerial() async throws {
        let api = ServiceStub()
        let work = try api.restore()
        try work.store(route.path, job)
        for mismatch: Record in [
            ["manufacturer_text": "North Air Plus"], ["serial": "AB+1"], ["serial": "aB+1 "],
            ["tenant_id": "elsewhere"], ["site_version": 0], ["version": 0],
        ] {
            api.request = { [self] _, _ in ["items": [unit.adding(mismatch)]] }
            let result = try await work.unitMatch(route, fields)
            XCTAssertNil(result)
            XCTAssertTrue(try work.cached("/assets/" + unit.id).isEmpty)
        }
        api.request = { _, _ in
            XCTFail("Missing serial")
            return [:]
        }
        let none = try await work.unitMatch(route, ["manufacturer": "North Air", "serial": "  "])
        XCTAssertNil(none)
    }

    @MainActor func testOfflineDirectoryAcrossPagesAndRefusedSites() async throws {
        let api = ServiceStub()
        let work = try api.restore()
        try work.queueNewJob([:], id: route.id)
        let others = (0..<55).map { index in unit.adding(["id": uuid7(), "manufacturer_text": "A\(index)"]) }
        try work.store("/assets", ["items": others + [unit]])
        let result = try await work.unitMatch(route, fields)
        let review = try XCTUnwrap(result)
        let asset = try XCTUnwrap(review.rows("items").first)
        XCTAssertTrue(review.flag("saved"))
        XCTAssertEqual(
            try work.unitMatchSelection(route, fields, review, asset).obj("body").str("asset_id"), unit.id)
        api.request = { _, _ in throw ServiceError("Denied", status: 403) }
        _ = try? await work.get("/sites/" + unit.str("site_id"))
        XCTAssertThrowsError(try work.unitMatchSelection(route, fields, review, asset))
        api.request = { _, _ in throw URLError(.notConnectedToInternet) }
        let refused = try await work.unitMatch(route, fields)
        XCTAssertNil(refused)
        XCTAssertEqual(work.queue.count, 1)
    }

    @MainActor func testLateResponseAndStaleConfirmationCannotWrite() async throws {
        let api = ServiceStub()
        let work = try api.restore()
        try work.store(route.path, job)
        var current = true
        api.request = { [self] _, _ in
            current = false
            return ["items": [unit]]
        }
        do {
            _ = try await work.unitMatch(route, fields) { current }
            XCTFail()
        } catch is CancellationError {}
        XCTAssertTrue(try work.cached("/assets/" + unit.id).isEmpty)
        let result = try await work.unitMatch(route, fields)
        let review = try XCTUnwrap(result)
        let asset = try XCTUnwrap(review.rows("items").first)
        var edited = fields
        edited["serial"] = "Ab+1"
        XCTAssertThrowsError(try work.unitMatchSelection(route, edited, review, asset))
        XCTAssertThrowsError(try work.unitMatchSelection(route, fields, review, asset.adding(["id": uuid7()])))
        try work.store("/sites/" + unit.str("site_id"), ["id": unit.str("site_id"), "version": 3, "name": "Annex"])
        XCTAssertThrowsError(try work.unitMatchSelection(route, fields, review, asset))
        try work.store(route.path, job.adding(["assigned_to": "other", "version": 2]))
        do {
            _ = try await work.unitMatch(route, fields)
            XCTFail()
        } catch is ServiceError {}
        XCTAssertTrue(work.queue.isEmpty)
    }

    @MainActor func testLookupOutageAllowsNewEntryButAccountRetirementDoesNot() async throws {
        let api = ServiceStub()
        let work = try api.restore()
        try work.store(route.path, job)
        api.request = { _, _ in throw ServiceError("Unavailable", status: 503) }
        let result = try await work.unitMatch(route, fields)
        XCTAssertNil(result)
        api.request = { _, _ in throw ServiceError("Update", status: 426) }
        do {
            _ = try await work.unitMatch(route, fields)
            XCTFail()
        } catch {}
        XCTAssertTrue(work.updateRequired)
        XCTAssertTrue(work.queue.isEmpty)
    }
}
