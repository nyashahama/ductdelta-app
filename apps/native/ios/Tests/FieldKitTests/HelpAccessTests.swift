import XCTest

@testable import FieldKit

final class HelpAccessTests: XCTestCase {
    private let visit: Record = [
        "id": "visit", "job_id": "job", "status": "active", "equipment_at_start": ["id": "unit"],
    ]
    private var order: Record {
        [
            "id": "job", "version": 1, "assigned_to": "tech", "status": "in_progress", "asset_id": "unit",
            "session": visit,
        ]
    }
    private let answer: Record = [
        "id": "reply", "session_id": "visit", "job_id": "job", "requested_by": "tech",
        "status": "answered", "reply": "Confirm the label",
    ]
    private let path = "/sessions/visit/help"

    @MainActor private func denied(_ work: Workspace) async {
        do {
            _ = try await work.loadHelp("visit")
            XCTFail("Unexpected access to visit help")
        } catch { XCTAssertTrue(error is ServiceError || error is URLError) }
    }

    @MainActor func testOfflineDraftNeedsBothParentsButNoPreviousQuestions() async throws {
        let service = ServiceStub()
        let work = try service.restore()
        try work.store("/sessions/visit", visit)
        await denied(work)
        try work.store("/jobs/job", order)
        let form = try await work.loadHelp("visit")
        XCTAssertTrue(form.flag("saved"))
        XCTAssertFalse(form.flag("active"))
        XCTAssertTrue(form.rows("requests").isEmpty && form.rows("recipients").isEmpty)
        XCTAssertTrue(try work.cached(path).isEmpty)
        let other = try service.restore("other")
        await denied(other)
    }

    @MainActor func testParentChangesAndPendingEndBlockHelpEvenForALead() async throws {
        let service = ServiceStub()
        let work = try service.restore(role: "lead")
        try work.store("/sessions/visit", visit)
        try work.store("/jobs/job", order)
        for action in ["close", "abandon"] {
            try work.enqueue([change("visit", "/sessions/visit/" + action, [:])])
            await denied(work)
            try work.discard("visit")
        }
        for update: Record in [
            ["assigned_to": "someone"], ["asset_id": "replacement"], ["tenant_id": "other"],
            ["session": visit.adding(["id": "replacement"])], ["status": "closed"],
        ] {
            service.request = { [self] url, _ in
                if url == "/sessions/visit" { return visit }
                XCTAssertEqual(url, "/jobs/job")
                return order.adding(update)
            }
            await denied(work)
        }
    }

    @MainActor func testConnectionLostWhileFetchingHistoryPreservesOnlyVerifiedReplies() async throws {
        let service = ServiceStub()
        let work = try service.restore()
        let old = [
            answer, answer.adding(["job_id": "other"]), answer.adding(["requested_by": "other"]),
            answer.adding(["tenant_id": "other"]), answer.adding(["status": "acknowledged"]),
        ]
        try work.store(path, ["requests": old, "recipients": [["id": "lead"]]])
        service.request = { [self] url, _ in
            if url == "/sessions/visit" { return visit }
            if url == "/jobs/job" { return order }
            throw URLError(.networkConnectionLost)
        }
        let saved = try await work.loadHelp("visit")
        XCTAssertTrue(saved.flag("saved") && saved.rows("recipients").isEmpty)
        XCTAssertEqual(saved.rows("requests").count, 1)
        XCTAssertEqual(saved.rows("requests").first?.str("job_id"), "job")
        try work.store(path, [:])
        let draft = try await work.loadHelp("visit")
        XCTAssertTrue(draft.flag("saved") && draft.rows("requests").isEmpty)
    }

    @MainActor func testOnlyMatchingAnswersSurviveOfflineAndRefusalLocksHistory() async throws {
        let service = ServiceStub()
        let work = try service.restore()
        service.request = { [self] url, body in
            XCTAssertNil(body)
            if url == "/sessions/visit" { return visit }
            if url == "/jobs/job" { return order }
            XCTAssertEqual(url, path)
            return [
                "active": true, "recipients": [["id": "lead"]],
                "requests": [answer, answer.adding(["id": "open", "status": "sent"])],
            ]
        }
        let online = try await work.loadHelp("visit")
        XCTAssertTrue(online.flag("active"))
        XCTAssertEqual(online.rows("recipients").first?.id, "lead")
        service.request = { _, _ in throw URLError(.notConnectedToInternet) }
        let saved = try await work.loadHelp("visit")
        XCTAssertTrue(saved.flag("saved") && saved.rows("recipients").isEmpty)
        XCTAssertEqual(saved.rows("requests").map(\.id), ["reply"])
        service.request = { [self] url, _ in
            if url == "/sessions/visit" { return visit }
            if url == "/jobs/job" { return order }
            throw ServiceError("Denied", status: 403)
        }
        await denied(work)
        XCTAssertTrue(try work.cached(path).isEmpty)
        service.request = { _, _ in throw URLError(.notConnectedToInternet) }
        let again = try service.restore()
        await denied(again)
    }

    @MainActor func testLateReassignmentAndForeignHistoryCannotEnableSending() async throws {
        let service = ServiceStub()
        let work = try service.restore()
        for foreign in [true, false] {
            service.request = { [self] url, _ in
                if url == "/sessions/visit" { return visit }
                if url == "/jobs/job" { return order }
                if foreign { return ["active": true, "requests": [answer.adding(["job_id": "other"])]] }
                try work.store("/jobs/job", order.adding(["version": 2, "assigned_to": "other"]))
                return ["active": true, "requests": [Record]()]
            }
            await denied(work)
            XCTAssertTrue(try work.cached(path).rows("requests").isEmpty)
        }
    }
}
