import XCTest

@testable import FieldKit

final class DirectEditTests: XCTestCase {
    private let route = Route(.edit, "fix", "unit", 3)
    private let report: Record = [
        "id": "fix", "job_id": "job", "asset_id": "unit", "session_id": "visit",
        "version": 3, "root_cause": "Worn belt", "action": "Inspected", "confirmed_by": "tech",
        "editable_until": "2099-01-01T00:00:00Z",
    ]
    private let fields = ["action": "Replaced belt", "notes": "Retested"]
    private let patch: Record = ["action": "Replaced belt", "notes": "Retested"]

    @MainActor func testUncertainOutcomeRetainsFormAndKeyUntilExactConfirmation() async throws {
        let api = ServiceStub()
        let work = try api.restore()
        try work.store(route.path, report)
        var keys = [String]()
        api.inspect = { method, key, version in
            XCTAssertEqual(method, "PATCH")
            XCTAssertEqual(version, 3)
            keys.append(key)
        }
        let first = try work.stageEdit(route, report, fields, patch)
        api.request = { [self] path, body in
            XCTAssertEqual(path, route.path)
            XCTAssertEqual(body as? [String: String], fields)
            throw URLError(.networkConnectionLost)
        }
        do {
            _ = try await work.sendEdit(first)
            XCTFail()
        } catch {}
        let restored = try api.restore()
        let draft = try XCTUnwrap(restored.drafts[route.draft] as? [String: String])
        XCTAssertEqual(draft["action"], "Replaced belt")
        XCTAssertTrue(restored.queue.isEmpty)
        let retry = try restored.stageEdit(route, report, draft, patch)
        let updated = report.adding(patch).adding(["version": 4])
        api.request = { _, _ in updated }
        let outcome = try await restored.sendEdit(retry)
        XCTAssertTrue(outcome.accepted)
        XCTAssertEqual(keys.count, 2)
        XCTAssertEqual(Set(keys).count, 1)
        XCTAssertNotNil(UUID(uuidString: keys.first ?? ""))
        XCTAssertNil(try api.restore().drafts[route.draft])
        XCTAssertEqual(try restored.cached(route.path).int("version"), 4)
    }

    @MainActor func testEditedContentGetsAFreshKeyAndOnlyTrustedCurrentIsShown() async throws {
        for wrong in [false, true] {
            let api = ServiceStub()
            let work = try api.restore()
            let first = try work.stageEdit(route, report, fields, patch)
            let nextPatch = ["action": "Realigned pulley"]
            let next = try work.stageEdit(route, report, nextPatch, nextPatch)
            XCTAssertNotEqual(first.key, next.key)
            var calls = 0
            api.request = { [self] _, body in
                calls += 1
                if body == nil { throw URLError(.notConnectedToInternet) }
                let other = report.adding([
                    "version": 5, "action": "Another repair", "session_id": wrong ? "other" : "visit",
                ])
                throw ServiceError("Changed", status: 412, current: other)
            }
            do {
                _ = try await work.sendEdit(first)
                XCTFail()
            } catch {}
            XCTAssertEqual(calls, 0)
            let outcome = try await work.sendEdit(next)
            XCTAssertFalse(outcome.accepted)
            XCTAssertEqual(outcome.current.str("action"), wrong ? "" : "Another repair")
            XCTAssertEqual(try api.restore().drafts.obj(route.draft).str("action"), "Realigned pulley")
        }
    }

    @MainActor func testMismatchedResponseAndLongWaitNeverClearTheDraftOrQueueAnEdit() async throws {
        let api = ServiceStub()
        let work = try api.restore()
        XCTAssertThrowsError(
            try work.stageEdit(route, report.adding(["reviewed_at": "2026-04-05T12:00:00Z"]), fields, patch))
        XCTAssertThrowsError(try work.stageEdit(route, report.adding(["saved": true]), fields, patch))
        let edit = try work.stageEdit(route, report, fields, patch)
        var calls = 0
        api.request = { [self] _, _ in
            calls += 1
            if calls == 1 { throw ServiceError("Wait", status: 429, retryAfter: 4) }
            return report.adding(["version": 4, "asset_id": "unrelated"])
        }
        do {
            _ = try await work.sendEdit(edit)
            XCTFail()
        } catch let issue as ServiceError { XCTAssertEqual(issue.retryAfter, 4) }
        XCTAssertEqual(calls, 1)
        do {
            _ = try await work.sendEdit(edit)
            XCTFail()
        } catch {}
        XCTAssertTrue(work.queue.isEmpty)
        XCTAssertEqual(try api.restore().drafts.obj(route.draft).str("notes"), "Retested")
        XCTAssertTrue(try work.cached(route.path).isEmpty)
    }

    @MainActor func testRightRevisionWithOldWorkDoesNotRetireTheEdit() async throws {
        let api = ServiceStub()
        let work = try api.restore()
        try work.store(route.path, report)
        let first = try work.stageEdit(route, report, fields, patch)
        api.request = { [self] _, _ in report.adding(["version": 4, "notes": "Retested"]) }
        do {
            _ = try await work.sendEdit(first)
            XCTFail("The repair still says Inspected")
        } catch let issue as ServiceError {
            XCTAssertEqual(issue.message, ReportStrings.editNotConfirmed)
        }
        let restored = try api.restore()
        XCTAssertEqual(try restored.cached(route.path).int("version"), 3)
        XCTAssertEqual(restored.drafts.obj(route.draft).str("action"), "Replaced belt")
        let retry = try restored.stageEdit(route, report, fields, patch)
        XCTAssertEqual(retry.key, first.key)
        api.request = { [self] _, _ in report.adding(patch).adding(["version": 4]) }
        let outcome = try await restored.sendEdit(retry)
        XCTAssertTrue(outcome.accepted)
        XCTAssertNil(restored.drafts[route.draft])
    }
}
