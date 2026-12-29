import XCTest

@testable import FieldKit

final class SearchEntryTests: XCTestCase {
    func testOnlySearchInputsClearTheirResultSet() {
        for (page, key): (Page, String) in [
            (.library, "q"), (.library, "modelQuery"), (.new, "siteQuery"), (.find, "q"), (.identify, "unit"),
        ] {
            XCTAssertTrue(Route(page).searchInput(key))
        }
        XCTAssertFalse(Route(.reading).searchInput("unit"))
        XCTAssertFalse(Route(.new).searchInput("site"))
        XCTAssertFalse(Route(.job).searchInput("q"))
        XCTAssertFalse(Route(.library).searchInput("document"))
        for key in ["site", "manufacturer", "model"] {
            XCTAssertTrue(Route(.identify).resetSearch(key))
        }
        XCTAssertFalse(Route(.new).resetSearch("site"))
        XCTAssertFalse(Route(.identify).resetSearch("voltage"))
    }

    @MainActor func testClearingManualSearchKeepsOnlyTheEquipmentFilter() async throws {
        let api = ServiceStub()
        let work = try api.restore()
        let model = FieldModel(workspace: work, specs: [:])
        try await model.open(Route(.library))
        model.fields = [
            "q": "E7", "kind": "fault_table", "document": "guide", "jump": "15", "filter": "model",
            "filterName": "Air unit", "pageCount": "60", "manualResult": "part",
        ]
        model.results = ["hits": [["id": "part"]]]
        model.clearManualSearch()
        for name in ["q", "kind", "document", "jump", "pageCount", "manualResult"] {
            XCTAssertTrue(model.field(name).isEmpty, name)
        }
        XCTAssertEqual(model.libraryModel, "model")
        XCTAssertEqual(model.field("filterName"), "Air unit")
        XCTAssertTrue(model.results.isEmpty)
        XCTAssertEqual(model.focusRequest, "q")
        XCTAssertTrue(model.route.draft.isEmpty)
        for name in ["kind", "filter", "document", "q"] {
            model.set("manualResult", "old")
            model.set(name, "new")
            XCTAssertEqual(model.field("manualResult"), "")
        }
    }

    @MainActor func testUnitSearchCannotRetainResultsAfterAddressOrSerialChanges() async throws {
        let api = ServiceStub()
        let work = try api.restore()
        let model = FieldModel(workspace: work, specs: [:])
        api.request = { _, _ in ["id": "work", "version": 4, "assigned_to": "tech", "status": "open"] }
        try await model.open(Route(.identify, "work", "", 4))
        model.set("unit", "K9")
        model.results = ["items": [["id": "K9"]]]
        model.set("unit", "K")
        XCTAssertTrue(model.results.isEmpty)
        model.results = ["items": [["id": "K9"]]]
        model.set("unit", "")
        XCTAssertTrue(model.results.isEmpty)
        try await model.open(Route(.library))
        model.results = ["hits": [["id": "from-another-manual"]]]
        model.set("document", "selected")
        XCTAssertTrue(model.results.isEmpty)
    }

    @MainActor func testLateKeystrokesCannotUndoClearOrWriteToTheNextSearch() async throws {
        let model = FieldModel(workspace: try ServiceStub().restore(), specs: [:])
        try await model.open(Route(.library))
        let typing = model.inputChange("q")
        typing("E")
        typing("E7")
        XCTAssertEqual(model.field("q"), "E7")
        model.clearManualSearch()
        typing("E7")
        XCTAssertEqual(model.field("q"), "")
        let newSearch = model.inputChange("q")
        newSearch("E9")
        typing("E7")
        XCTAssertEqual(model.field("q"), "E9")
        try await model.open(Route(.find))
        newSearch("E9")
        XCTAssertEqual(model.field("q"), "")
    }
}
