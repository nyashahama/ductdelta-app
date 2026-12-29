import XCTest

@testable import FieldKit

final class EditorFlowTests: XCTestCase {
    private let editor = Route(.edit, "report", "unit", 1)
    private let original: Record = [
        "id": "report", "job_id": "job", "asset_id": "unit", "version": 1, "confirmed_by": "tech",
        "editable_until": "2099-01-01T00:00:00Z", "action": "Replaced", "root_cause": "Motor",
        "service_result": "restored", "notes": "Verification: Supply voltage correct",
    ]

    @MainActor private func begin(_ api: ServiceStub, _ report: Record) async throws -> FieldModel {
        let work = try api.restore()
        let model = FieldModel(workspace: work, specs: [:])
        model.signedIn = true
        api.request = { [self] path, _ in
            if path == editor.path { return report }
            if path == "/assets/unit" { return ["id": "unit", "version": 1, "serial": "S1"] }
            throw ServiceError("Unavailable", status: 404)
        }
        try await model.open(editor)
        return model
    }

    @MainActor func testExpiryOrReviewPreventsSubmitFromSavedDraftWithoutLosingText() async throws {
        for new in [["editable_until": "2001-01-02T00:00:00Z"], ["reviewed_at": "2025-03-01T00:00:00Z"]] {
            let api = ServiceStub()
            try api.restore().saveDraft(editor.draft, fields: ["action": "Retested motor"])
            let model = try await begin(api, original.adding(new))
            XCTAssertFalse(model.editProblem.isEmpty)
            api.request = { _, _ in
                XCTFail("A read-only edit must not be submitted")
                return [:]
            }
            do {
                try await model.closeOut()
                XCTFail()
            } catch {}
            XCTAssertEqual(model.route, editor)
            XCTAssertEqual(model.field("action"), "Retested motor")
            XCTAssertTrue(model.workspace.queue.isEmpty)
            XCTAssertEqual(try api.restore().drafts.obj(editor.draft).str("action"), "Retested motor")
        }
    }

    @MainActor func testOnlyConfirmedEditCanDismissTheEditor() async throws {
        for success in [true, false] {
            let api = ServiceStub()
            let model = try await begin(api, original)
            model.set("notes", "Retested after replacement")
            XCTAssertTrue(model.editChanged)
            let changed = original.adding(["version": 2, "action": "Office edited the repair"])
            var saved: Record = [:]
            api.request = { [self] path, body in
                if path == "/assets/unit" { return ["id": "unit", "version": 1] }
                XCTAssertEqual(path, editor.path)
                if let body {
                    XCTAssertFalse(model.workspace.drafts.obj(editor.draft).str("notes").isEmpty)
                    if !success { throw ServiceError("Changed", status: 412, current: changed) }
                    saved = original.adding(body).adding(["version": 2])
                }
                return saved
            }
            try await model.closeOut()
            XCTAssertTrue(model.workspace.queue.isEmpty)
            if success {
                XCTAssertEqual(model.route.page, .report)
                XCTAssertEqual(model.record.int("version"), 2)
                XCTAssertNil(model.workspace.drafts[editor.draft])
            } else {
                XCTAssertEqual(model.route, editor)
                XCTAssertFalse(model.editProblem.isEmpty)
                XCTAssertEqual(model.competingEdit.str("action"), "Office edited the repair")
                XCTAssertEqual(model.field("notes"), "Retested after replacement")
                XCTAssertEqual(try api.restore().drafts.obj(editor.draft).str("notes"), model.field("notes"))
            }
        }
    }

    @MainActor func testRevertingToSubmittedValuesRemovesTheDraftAndSkipsThePatch() async throws {
        let api = ServiceStub()
        let model = try await begin(api, original)
        model.set("action", "Changed")
        XCTAssertTrue(model.flush())
        XCTAssertNotNil(model.workspace.drafts[editor.draft])
        model.set("action", " Replaced ")
        XCTAssertFalse(model.editChanged)
        XCTAssertTrue(model.flush())
        XCTAssertNil(model.workspace.drafts[editor.draft])
        api.inspect = { method, _, _ in XCTAssertEqual(method, "GET") }
        try await model.closeOut()
        XCTAssertEqual(model.route.page, .report)
        XCTAssertNil(try api.restore().drafts[editor.draft])
    }

    @MainActor func testCannotShowAnExplicitlyForeignOrRefusedReport() async throws {
        for wrong in [original.adding(["tenant_id": "elsewhere"]), original.adding(["refused": true])] {
            let api = ServiceStub()
            do {
                _ = try await begin(api, wrong)
                XCTFail("Invalid report was displayed")
            } catch {}
            XCTAssertTrue(try api.restore().cached(editor.path).isEmpty)
        }
    }
}
