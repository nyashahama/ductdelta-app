import XCTest

@testable import FieldKit

final class EditReceiptTests: XCTestCase {
    private let source: Record = [
        "id": "fix", "job_id": "job", "asset_id": "unit", "session_id": "visit", "version": 3,
    ]
    private let patch: Record = ["action": "Replaced belt"]

    func testOnlyTheSubmittedReportAndNextRevisionCanConfirmAnEdit() {
        let original = change("fix", "/fix-records/fix", patch, method: "PATCH", version: 3)
        let edit = original.adding(["edit_source": source])
        let reply = source.adding(patch).adding(["root_cause": "Worn belt", "version": 4])
        XCTAssertTrue(validReceipt(edit, reply))
        XCTAssertFalse(validReceipt(original, reply))
        for name in ["id", "job_id", "asset_id", "session_id"] {
            XCTAssertFalse(validReceipt(edit, reply.adding([name: "other"])), name)
            XCTAssertFalse(validReceipt(edit, reply.adding([name: NSNull()])), name)
        }
        for version in [2, 3, 5] {
            XCTAssertFalse(validReceipt(edit, reply.adding(["version": version])))
        }
        for change in [
            ["if_match": "3"], ["if_match": "\"2\""], ["method": "POST"], ["resource_id": "other"],
            ["path": "/v1/fix-records/fix/review"],
        ] {
            XCTAssertFalse(validReceipt(edit.adding(change), reply))
        }
    }

    func testManualEditsBindAnExplicitlyAbsentVisit() throws {
        var manual = source.adding(["notes": "Private notes"])
        manual.removeValue(forKey: "session_id")
        let edit = try editChange(manual, patch)
        XCTAssertTrue(edit.obj("edit_source")["session_id"] is NSNull)
        XCTAssertNil(edit.obj("edit_source")["notes"])
        let reply = manual.adding(patch).adding(["root_cause": "Worn belt", "version": 4])
        XCTAssertTrue(validReceipt(edit, reply))
        XCTAssertTrue(validReceipt(edit, reply.adding(["session_id": NSNull()])))
        for value: Any in ["visit", "", false] {
            XCTAssertFalse(validReceipt(edit, reply.adding(["session_id": value])))
        }
        XCTAssertThrowsError(try editChange(manual.adding(["session_id": false]), patch))
        XCTAssertThrowsError(try bindEditSource(edit, source))
    }

    @MainActor func testMismatchedReceiptPreservesOriginalEditAndCacheAcrossRestarts() async throws {
        let path = "/fix-records/fix"
        let report = source.adding(["root_cause": "Worn belt", "action": "Inspected"])
        let valid = report.adding(patch).adding(["version": 4])
        // Include a change saved before report identity was recorded locally.
        for edit in [try editChange(report, patch), change("fix", path, patch, method: "PATCH", version: 3)] {
            let api = ServiceStub()
            let work = try api.restore()
            try work.store(path, report)
            try work.enqueue([edit])
            var reply = valid.adding(["asset_id": "another"])
            api.request = { path, body in
                XCTAssertEqual(path, "/sync")
                let sent = try XCTUnwrap(body?.rows("mutations").first)
                XCTAssertNil(sent["edit_source"])
                XCTAssertEqual(sent.obj("body") as? [String: String], ["action": "Replaced belt"])
                XCTAssertEqual(sent.str("idempotency_key"), edit.id)
                return ["results": [["id": edit.id, "status": 200, "body": reply] as Record]]
            }
            try await work.sync()
            let restored = try api.restore()
            XCTAssertEqual(restored.queue.first?.obj("edit_source").str("asset_id"), "unit")
            XCTAssertEqual(try restored.cached(path).str("action"), "Inspected")
            reply = valid
            try await restored.sync()
            XCTAssertTrue(restored.queue.isEmpty)
            XCTAssertEqual(try restored.cached(path).str("action"), "Replaced belt")
        }
    }

    @MainActor func testMissingSourceRequiresAnExactOriginalBeforeAnyReplay() async throws {
        let path = "/fix-records/fix"
        for scenario in ["valid", "wrong", "denied", "unknown", "tenant"] {
            let api = ServiceStub()
            let work = try api.restore()
            let edit = change("fix", path, patch, method: "PATCH", version: 3)
            try work.enqueue([edit])
            var seen = [String]()
            api.request = { [self] target, body in
                seen.append(target)
                if target == path {
                    if scenario == "denied" { throw ServiceError("Access denied", status: 403) }
                    if scenario == "unknown" { throw ServiceError("Down", status: 503) }
                    if scenario == "tenant" { return source.adding(["tenant_id": "other"]) }
                    return scenario == "wrong" ? source.adding(["version": 4]) : source
                }
                let sent = try XCTUnwrap(body?.rows("mutations").first)
                XCTAssertEqual(sent.id, edit.id)
                XCTAssertNil(sent["edit_source"])
                return ["results": [Record]()]
            }
            do { try await work.sync() } catch { XCTAssertEqual(scenario, "unknown") }
            XCTAssertEqual(seen, scenario == "valid" ? [path, "/sync"] : [path])
            let row = try XCTUnwrap(api.restore().queue.first)
            XCTAssertEqual(row.id, edit.id)
            XCTAssertEqual(row.str("error").isEmpty, scenario == "valid" || scenario == "unknown")
            XCTAssertEqual(row.obj("edit_source").id, scenario == "valid" ? "fix" : "")
            XCTAssertTrue(try work.cached(path).isEmpty)
        }
    }

    @MainActor func testLegacyEditNeverRebasesOntoLaterCachedReport() async throws {
        let api = ServiceStub()
        let work = try api.restore()
        let edit = change("fix", "/fix-records/fix", patch, method: "PATCH", version: 3)
        try work.store("/fix-records/fix", source.adding(["version": 4]))
        try work.enqueue([edit])
        api.request = { _, _ in
            XCTFail("Unverified edit was sent")
            return [:]
        }
        try await work.sync()
        let pending = try XCTUnwrap(api.restore().queue.first)
        XCTAssertEqual(pending.id, edit.id)
        XCTAssertEqual(pending.str("if_match"), "\"3\"")
        XCTAssertFalse(pending.str("error").isEmpty)
        XCTAssertNil(pending["edit_source"])
    }
}
