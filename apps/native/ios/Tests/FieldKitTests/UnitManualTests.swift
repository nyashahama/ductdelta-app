import XCTest

@testable import FieldKit

final class UnitManualTests: XCTestCase {
    let asset: Record = [
        "id": "a", "version": 1, "has_manuals": true, "equipment_model_id": "m", "model_text": "AR-48",
    ]
    let unit = ManualUnit(id: "a", model: "m", name: "AR-48")
    let route = Route(.library, "a", "m")
    let bundle: Record = [
        "equipment_model_id": "m", "fault_codes": [], "parts": [],
        "pages": [
            [
                "id": "p", "document_id": "d", "document_title": "AR-48", "number": 1, "text": "Check the model",
                "warnings": [],
            ] as Record
        ],
    ]

    @MainActor func testTheUnitActionCannotBecomeACompanySearch() async throws {
        XCTAssertEqual(unitManualRoute("a", asset), route)
        XCTAssertNil(unitManualRoute("b", asset))
        for edit: Record in [["equipment_model_id": ""], ["equipment_model_id": "a/b"], ["has_manuals": false]] {
            XCTAssertNil(unitManualRoute("a", asset.adding(edit)))
        }
        XCTAssertNil(unitManualRoute("a", ["id": "a", "equipment_model_id": "m"]))
        let work = try ServiceStub().restore()
        XCTAssertNil(work.linkedManual(route))
        try work.store("/assets/a", asset)
        XCTAssertEqual(work.linkedManual(route), unit)
        XCTAssertNil(work.linkedManual(Route(.library, "a", "other")))
        try work.store("/assets/a", asset.adding(["version": 2, "has_manuals": false]))
        XCTAssertNil(work.linkedManual(route))
    }

    @MainActor func testAStaleUnitLinkCannotFetchOrReadAPage() async throws {
        let api = ServiceStub()
        let work = try api.restore()
        try work.store("/assets/a", asset.adding(["equipment_model_id": "different"]))
        let model = FieldModel(workspace: work, specs: [:])
        api.request = { _, _ in
            XCTFail("No manual request should be issued")
            return [:]
        }
        try await model.open(route)
        XCTAssertFalse(model.manualAccess)
        try await model.open(Route(.document, "p", "m"))
        XCTAssertFalse(model.manualAccess)
        XCTAssertTrue(model.record.isEmpty)
        api.request = { path, _ in
            XCTAssertEqual(path, "/documents?limit=1")
            return ["items": [Record]()]
        }
        try await model.open(Route(.library))
        XCTAssertTrue(model.manualAccess)
        XCTAssertEqual(model.companyManuals, .empty)
    }

    @MainActor func testOnlyAFreshMatchRestoresTheUnitAfterRestart() async throws {
        let api = ServiceStub()
        var work = try api.restore()
        api.request = { [bundle] _, _ in bundle }
        try await work.manuals.fetch(unit, work)
        for status in [0, 403, 404, 410] {
            api.request = { _, _ in
                if status > 0 { throw ServiceError("Gone", status: status) }
                return ["pages": [], "fault_codes": [], "parts": []]
            }
            do {
                try await work.manuals.fetch(unit, work)
                XCTFail("A changed link needs review")
            } catch {}
            XCTAssertTrue(work.manuals.state.changed.contains(unit.id))
            work = try api.restore()
            try await work.manuals.load()
            XCTAssertEqual(work.manuals.state.changed, ["a"])
            XCTAssertTrue(work.manuals.state.complete("m"))
            api.request = { [bundle] _, _ in bundle }
            try await work.manuals.fetch(ManualUnit(id: "b", model: "m", name: "AR-48"), work)
            XCTAssertTrue(work.manuals.state.changed.contains(unit.id))
            try await work.manuals.fetch(unit, work)
            XCTAssertTrue(work.manuals.state.changed.isEmpty)
        }
        api.request = { _, _ in throw URLError(.notConnectedToInternet) }
        do {
            try await work.manuals.fetch(unit, work)
            XCTFail()
        } catch {}
        XCTAssertTrue(work.manuals.state.changed.isEmpty)
        XCTAssertTrue(work.manuals.state.complete("m"))
    }
}
