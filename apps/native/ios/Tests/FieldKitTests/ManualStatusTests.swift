import XCTest

@testable import FieldKit

final class ManualStatusTests: XCTestCase {
    func testOnlyAConfirmedEmptyListMeansNoCompanyManuals() {
        XCTAssertEqual(manualPresence(["items": [Record]()]), .empty)
        XCTAssertEqual(manualPresence(["items": [["id": "p", "status": "processing"] as Record]]), .processing)
        XCTAssertEqual(manualPresence(["items": [["id": "p", "status": "ready"] as Record]]), .present)
        for value: Record in [
            [:], ["items": "invalid"], ["items": [Record()]], ["items": [Record](), "next_cursor": "later"],
        ] {
            XCTAssertEqual(manualPresence(value), .unknown)
        }
        XCTAssertTrue(validManualQuery("7"))
        XCTAssertTrue(validManualQuery(String(repeating: "𝒜", count: 300)))
        XCTAssertFalse(validManualQuery(" "))
        XCTAssertFalse(validManualQuery(String(repeating: "0", count: 301)))
    }

    @MainActor func testLookupUsesCurrentAccountAndThePublicUploadLinkCarriesNoContext() async throws {
        let api = ServiceStub()
        let work = try api.restore()
        XCTAssertNil(work.manualUpload)
        api.request = { path, _ in
            XCTAssertEqual(path, "/library/contact")
            return ["name": "Dana", "role": "lead"]
        }
        let response = try await work.manualAdvice()
        XCTAssertTrue(response.contains("Dana"))
        api.request = { _, _ in ["name": "Not authorized", "role": "tech"] }
        let fallback = try await work.manualAdvice()
        XCTAssertFalse(fallback.contains("Not authorized"))
        api.request = { _, _ in throw URLError(.notConnectedToInternet) }
        let offline = try await work.manualAdvice()
        XCTAssertEqual(offline, fallback)
        for role in ["lead", "admin"] {
            let manager = try api.restore("manager", role: role)
            XCTAssertEqual(manager.manualUpload, api.origin + "/admin/documents/new")
        }
    }

    func testTheJobIndicatesExactlyWhichPagesCanBeRead() throws {
        let asset: Record = ["id": "a", "equipment_model_id": "m", "has_manuals": true]
        var state = ManualState(revision: 1)
        XCTAssertEqual(state.summary(asset), "No pages saved")
        let base: Record = [
            "document_id": "d", "document_title": "Aero", "text": "Operating limits", "warnings": [],
        ]
        let page = base.adding(["id": "one", "number": 1])
        let scan = base.adding(["id": "two", "number": 2, "image_url": "https://images.example.test/page"])
        func save(_ pages: [Record]) throws -> ManualIndex {
            try ManualIndex().accept(
                ["pages": pages, "equipment_model_id": "m", "fault_codes": [], "parts": []], model: "m",
                title: "Aero")
        }
        state.index = try save([page])
        XCTAssertEqual(state.summary(asset), "Text saved")
        state.index = try save([page, scan])
        XCTAssertEqual(state.summary(asset), "Text saved · Scan needs a connection")
        state.available = ["two"]
        XCTAssertEqual(state.summary(asset), "Text and scans saved")
        state.changed = ["a"]
        XCTAssertEqual(state.summary(asset), "Check manual match")
        XCTAssertEqual(state.summary(asset.adding(["has_manuals": false])), "No matching manual")
        XCTAssertNil(ManualState().summary(asset))
    }
}
