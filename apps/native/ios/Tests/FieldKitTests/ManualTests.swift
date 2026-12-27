import XCTest

@testable import FieldKit

final class ManualTests: XCTestCase {
    let model = "m1"
    let page: Record = [
        "id": "p1", "document_id": "doc", "document_title": "Aero Handbook", "number": 1, "kind": "wiring",
        "image_url": "https://files.example.test/temporary", "text": "Power supply", "warnings": ["Isolate power."],
    ]
    let part: Record = [
        "id": "x", "page_id": "p1", "document_id": "doc", "page_number": 1, "part_number": "AR-101",
        "description": "Fan",
    ]
    let code: Record = [
        "id": "c", "page_id": "p1", "document_id": "doc", "page_number": 1, "code": "A1", "meaning": "Supply",
        "probable_causes": ["Disconnect"],
    ]
    func bundle(_ model: String, _ pages: [Record]) -> Record {
        [
            "equipment_model_id": model, "pages": pages, "parts": pages.isEmpty ? [] : [part],
            "fault_codes": pages.isEmpty ? [] : [code],
        ]
    }
    @MainActor func testDelayedReturnOnlyRevealsTheCurrentLibraryResultOnce() async throws {
        let state = FieldModel(workspace: try ServiceStub().restore(), specs: [:])
        let selected = manualResultKey(part)
        var scrolls = 0
        state.set("manualResult", selected)
        state.revealManualResult(selected) { scrolls += 1 }
        XCTAssertEqual(scrolls, 0)
        XCTAssertEqual(state.field("manualResult"), selected)

        try await state.open(Route(.library))
        state.set("manualResult", selected)
        state.revealManualResult(manualResultKey(code)) { scrolls += 1 }
        XCTAssertEqual(scrolls, 0)
        XCTAssertEqual(state.field("manualResult"), selected)

        state.revealManualResult(selected) {
            XCTAssertEqual(state.field("manualResult"), selected)
            scrolls += 1
        }
        XCTAssertTrue(state.field("manualResult").isEmpty)
        state.revealManualResult(selected) { scrolls += 1 }
        XCTAssertEqual(scrolls, 1)
    }

    @MainActor func testManualResultCanFollowAVisitThatArrivesAfterTheList() async throws {
        let state = FieldModel(workspace: try ServiceStub().restore(), specs: [:])
        try await state.open(Route(.library))
        state.dayOrder = ["id": "j", "session": ["id": "v"]]
        let selected = manualResultKey(part)
        state.set("manualResult", selected)
        var positions = 0
        state.revealManualResult(selected) { positions += 1 }
        XCTAssertEqual(positions, 1)
        XCTAssertEqual(state.field("manualResult"), selected)

        state.dayVisit = ["id": "v", "job_id": "j"]
        state.revealManualResult(selected) { positions += 1 }
        XCTAssertEqual(positions, 2)
        XCTAssertTrue(state.field("manualResult").isEmpty)
    }

    @MainActor func testManualDragOrFailedVisitEndsAutomaticPositioning() async throws {
        let state = FieldModel(workspace: try ServiceStub().restore(), specs: [:])
        try await state.open(Route(.library))
        state.dayOrder = ["id": "j", "session": ["id": "v"]]
        state.dayVisit = ["id": "v", "job_id": "old"]
        let selected = manualResultKey(part)
        state.set("manualResult", selected)
        XCTAssertTrue(state.awaitingDayVisit)
        state.stopManualReturn()
        state.dayVisit = ["id": "v", "job_id": "j"]
        state.revealManualResult(selected) { XCTFail("User scroll wins") }

        state.dayVisit = [:]
        state.set("manualResult", selected)
        state.dayFailed = true
        XCTAssertFalse(state.awaitingDayVisit)
        state.revealManualResult(selected) {}
        XCTAssertTrue(state.field("manualResult").isEmpty)
        state.dayFailed = false
        state.dayOrder = ["id": "j", "session": ["id": "bad/id"]]
        XCTAssertFalse(state.awaitingDayVisit)
    }

    func testReturnToTheSelectedManualResultOnASharedPage() {
        let rows = [page, part, code]
        let selected = manualResultKey(part)
        XCTAssertEqual(manualResultIndex(rows, selected), 1)
        XCTAssertEqual(manualResultIndex([code, page, part], selected), 2)
        XCTAssertNil(manualResultIndex([code, page], selected))
        XCTAssertNil(manualResultIndex([part.adding(["page_id": "moved"])], selected))
        XCTAssertNil(manualResultIndex(rows, ""))
        XCTAssertEqual(manualResultKey([:]), "")
    }

    func testManualLabelsKeepThePageNumberAndDistinguishAMatchFromTheIndex() {
        let spec = page.adding(["kind": "spec"])
        let saved = ManualReference(spec, inBook: true, status: "Text saved")
        XCTAssertEqual(saved.title, "Specifications")
        XCTAssertEqual(saved.locator, "Page 1 · Text saved")
        XCTAssertEqual(saved.source, "")
        let hit = ManualReference(spec, inBook: false, status: "")
        XCTAssertEqual(hit.source, "Aero Handbook")
        XCTAssertEqual(hit.locator, "Page 1")
        let fault = code.adding(["document_title": "Code guide", "kind": "fault_table"])
        let result = ManualReference(fault, inBook: false, status: "Saved")
        XCTAssertEqual(result.title, "A1")
        XCTAssertEqual(result.locator, "Page 1 · Fault codes · Saved")
        XCTAssertEqual(result.source, "Code guide")
        let partID = part.adding(["part_number": "000-4.A"])
        XCTAssertEqual(ManualReference(partID, inBook: false, status: "").title, "000-4.A")
        let general = ManualReference(page.adding(["kind": "other"]), inBook: true, status: "Saved")
        XCTAssertEqual(general.title, "Page 1")
        XCTAssertEqual(general.locator, "Saved")
    }

    func testAssignedUnitUsesTheLatestRevisions() {
        let asset: Record = ["id": "asset", "equipment_model_id": "A", "version": 1]
        let job: Record = [
            "id": "work", "status": "open", "assigned_to": "tech", "asset_id": "asset", "version": 1,
            "details": ["asset": asset],
        ]
        let newer = job.adding([
            "id": "second", "status": "closed",
            "details": ["asset": asset.adding(["equipment_model_id": "B", "version": 2])],
        ])
        XCTAssertEqual(manualAssignments([job, newer], "tech").map(\.model), ["B"])
        let reassigned = job.adding(["version": 2, "assigned_to": "someone"])
        XCTAssertTrue(manualAssignments([reassigned, job], "tech").isEmpty)
        XCTAssertTrue(manualAssignments([job, job.adding(["status": "cancelled", "version": 2])], "tech").isEmpty)
    }
    func testRefreshReplacesOneModelAndPreservesSharedPages() throws {
        let second = page.adding(["id": "p2", "number": 2])
        let first = try ManualIndex().accept(bundle(model, [page, second]), model: model, title: "Aero AR")
        XCTAssertTrue(first.page("p1").str("image_url").isEmpty)
        XCTAssertEqual(first.page("p1").strings("warnings"), ["Isolate power."])
        XCTAssertTrue(first.matches(model, "fan", "parts").isEmpty)
        XCTAssertTrue(first.matches(model, "DISCONNECT", "fault_table").isEmpty)
        XCTAssertEqual(first.matches(model, "fan", "wiring").map(\.id), ["x"])
        XCTAssertEqual(first.matches(model, "DISCONNECT", "wiring").map(\.id), ["c"])
        XCTAssertEqual(first.matches(model, "supply", "wiring").map(\.id), ["c", "p1", "p2"])
        XCTAssertTrue(first.matches("m2", "power", "").isEmpty)
        XCTAssertEqual(first.neighbour("p1", 1)?.id, "p2")
        let shared = try first.accept(bundle("m2", [page]), model: "m2", title: "Other")
        XCTAssertEqual(shared.matches("", "AR-101", "").count, 1)
        let newest = try shared.accept(bundle(model, []), model: model, title: "Aero AR")
        XCTAssertTrue(newest.matches(model, "fan", "").isEmpty)
        XCTAssertEqual(newest.page("p1").id, "p1")
        XCTAssertTrue(newest.page("p2").isEmpty)
        XCTAssertNil(newest.neighbour("p1", 1))
        XCTAssertTrue(newest.removing(page: "p1").matches("", "fan", "").isEmpty)
    }

    func testSearchUsesCurrentSourcePageAcrossSharedModelsAndDocuments() throws {
        let extra = page.adding(["id": "p2", "document_id": "extra"])
        let source = bundle(model, [page, extra]).adding([
            "parts": [part, part.adding(["id": "y", "page_id": "p2", "document_id": "extra"])],
            "fault_codes": [code, code.adding(["id": "d", "page_id": "p2", "document_id": "extra"])],
        ])
        let first = try ManualIndex().accept(source, model: model, title: "Aero")
        let revised = page.adding(["kind": "procedure", "document_title": "Revised"])
        let saved = try first.accept(bundle("m2", [revised]), model: "m2", title: "Other")
        let index = ManualIndex(saved.snapshot)
        XCTAssertEqual(index.matches("", "supply", "wiring", "extra").map(\.id), ["d", "p2"])
        XCTAssertTrue(index.matches("m2", "fan", "", "extra").isEmpty)
        XCTAssertTrue(index.matches(model, "fan", "wiring", "doc").isEmpty)
        let hit = try XCTUnwrap(index.matches(model, "fan", "procedure", "doc").first)
        XCTAssertEqual(hit.id, "x")
        XCTAssertEqual(hit.str("kind"), "procedure")
        XCTAssertEqual(hit.str("document_title"), "Revised")
        XCTAssertEqual(index.matches(model, "A1", "procedure", "doc").map(\.id), ["c"])
    }

    func testExactIdentifiersPrecedeMentionsAndPagesStayInTheFirstBatch() throws {
        let mentions = (1...25).map {
            code.adding(["id": "f\($0)", "code": "0\($0)-A1", "meaning": "Check AR-101"])
        }
        let partial = part.adding(["id": "y", "part_number": "0-AR-101"])
        let source = bundle(model, [page.adding(["text": "AR-101 fan"])]).adding([
            "fault_codes": mentions + [code], "parts": [partial, part],
        ])
        let index = try ManualIndex().accept(source, model: model, title: "Aero")
        XCTAssertEqual(index.matches(model, "a1", "").first?.id, "c")
        let matches = index.matches(model, " ar-101 ", "")
        XCTAssertEqual(matches.first?.id, "x")
        XCTAssertEqual(matches.dropFirst(21).prefix(2).map(\.id), ["y", "p1"])
        XCTAssertEqual(Set(matches.map(\.id)).count, 28)
    }

    func testLateMatchPreviewKeepsCompletePartNumberAndLeavesSavedTextAlone() throws {
        let text =
            String(repeating: "Earlier section. ", count: 12) + "LPS-0042 pressure switch.\n003-420 inlet  sensor."
        let index = try ManualIndex().accept(
            bundle(model, [page.adding(["text": text])]), model: model, title: "Aero")
        let hit = try XCTUnwrap(index.matches(model, "420", "wiring").first)
        XCTAssertEqual(hit.str("snippet"), "003-420 inlet sensor.")
        XCTAssertTrue(hit.str("text").isEmpty)
        XCTAssertEqual(index.page("p1").str("text"), text)
    }

    func testRejectSubstitutedModelsReferencesAndAmbiguousPageNumbers() throws {
        let original = bundle(model, [page])
        for bad in [
            original.adding(["equipment_model_id": "another"]),
            original.adding(["parts": [part.adding(["page_number": 2])]]),
            original.adding(["fault_codes": [code.adding(["document_id": "other"])]]),
            bundle(model, [page, page.adding(["id": "p2"])]), bundle(model, [page, page.adding(["number": 3])]),
        ] {
            XCTAssertThrowsError(try ManualIndex().accept(bad, model: model, title: "Aero"))
        }
        let extra = page.adding(["id": "p3", "number": 3])
        let other = page.adding(["id": "p2", "document_id": "other", "number": 2])
        let index = try ManualIndex().accept(bundle(model, [extra, other, page]), model: model, title: "Aero")
        XCTAssertNil(index.neighbour("p1", 1))
        XCTAssertNil(index.neighbour("p3", -1))
        XCTAssertEqual(index.pages(model, "doc").map(\.id), ["p1", "p3"])
        XCTAssertNil(index.exact(model, "doc", 2))
    }

    func testStorageRechecksFilesAfterRestartAndRetainsTextWhenAScanWillNotFit() throws {
        let storage = TestStorage()
        let png = try XCTUnwrap(
            Data(
                base64Encoded:
                    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="))
        let store = ManualStore(storage, "demo", limit: png.count)
        let other = page.adding(["id": "p2", "number": 2])
        let text = try store.replace(bundle(model, [page, other]), model, "Aero")
        XCTAssertFalse(text.complete(model))
        XCTAssertFalse(try store.install("p1", Data([0, 1]), protected: []).available.contains("p1"))
        XCTAssertTrue(try store.install("p1", png, protected: []).available.contains("p1"))
        XCTAssertFalse(try store.install("p2", png, protected: [model]).available.contains("p2"))
        XCTAssertEqual(try store.read("p1"), png)
        XCTAssertTrue(try store.install("p2", png, protected: []).available.contains("p2"))
        XCTAssertNil(try store.read("p1"))
        store.close()
        XCTAssertThrowsError(try store.read("p2"))
        let again = ManualStore(storage, "demo")
        XCTAssertEqual(try again.load().available, ["p2"])
        let copy = try again.replace(bundle(model, [page]), model, "Aero")
        XCTAssertTrue(copy.available.isEmpty)
        XCTAssertNil(try again.read("p2"))
        XCTAssertTrue(try again.install("p1", png, protected: []).complete(model))
        storage.records = storage.records.filter { $0.value != png }
        let missing = try ManualStore(storage, "demo").load()
        XCTAssertFalse(missing.complete(model))
        XCTAssertEqual(missing.index.page("p1").str("text"), "Power supply")
    }

    func testReserveBeforeWritingAndNeverEvictProtectedScans() {
        let scans = [
            Scan(id: "b", bytes: 4, used: 2), Scan(id: "a", bytes: 4, used: 2), Scan(id: "c", bytes: 2, used: 1),
        ]
        XCTAssertEqual(scanEvictions(scans, 4, protected: ["c"], limit: 10), ["a"])
        XCTAssertEqual(scanEvictions(scans, 5, protected: ["c"], limit: 10), ["a", "b"])
        XCTAssertNil(scanEvictions(scans, 9, protected: ["c"], limit: 10))
        XCTAssertNil(scanEvictions(scans, 0, protected: [], limit: 10))
    }
}
