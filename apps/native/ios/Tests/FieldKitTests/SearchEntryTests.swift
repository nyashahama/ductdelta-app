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
}
