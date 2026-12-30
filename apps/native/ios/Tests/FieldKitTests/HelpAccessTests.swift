import XCTest

@testable import FieldKit

final class HelpAccessTests: XCTestCase {
    func testLeadTimesDistinguishTheTwoOccurrencesOfTheSameHour() throws {
        let zone = try XCTUnwrap(TimeZone(identifier: "America/Chicago"))
        let sent = "2026-11-01T06:25:00.123Z"
        XCTAssertEqual(leadTime(sent, zone), "1 Nov 2026 · 01:25 CDT")
        XCTAssertEqual(leadTime("2026-11-01T07:25:00Z", zone, sent: sent), "01:25 CST")
    }

    func testLeadTimesKeepTheDateAcrossCompanyMidnight() throws {
        let zone = try XCTUnwrap(TimeZone(identifier: "America/Chicago"))
        let sent = "2026-07-01T23:50:00Z"
        XCTAssertEqual(leadTime("2026-07-02T04:59:00Z", zone, sent: sent), "23:59 CDT")
        XCTAssertEqual(leadTime("2026-07-02T05:00:00Z", zone, sent: sent), "2 Jul 2026 · 00:00 CDT")
        XCTAssertEqual(leadTime(sent, .gmt, sent: "?"), "1 Jul 2026 · 23:50 UTC")
        XCTAssertEqual(leadTime("", zone, sent: sent), "")
    }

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

    @MainActor private func waitingModel(_ api: ServiceStub) async throws -> FieldModel {
        let model = FieldModel(workspace: try api.restore(), specs: [:])
        model.signedIn = true
        api.request = { [self] url, _ in
            if url == "/sessions/visit" { return visit }
            if url == "/jobs/job" { return order }
            XCTAssertEqual(url, path)
            return ["active": true, "requests": [answer.adding(["status": "sent", "reply": ""])]]
        }
        try await model.open(Route(.help, "visit"))
        XCTAssertTrue(model.waitingForReply)
        model.notice = "Question sent"
        return model
    }

    @MainActor func testLostSendKeepsTheSavedDraftUntilAMatchingOnlineRead() async throws {
        let api = ServiceStub()
        let model = try await waitingModel(api)
        let name = model.route.draft
        let row = answer.adding([
            "question": "Check the panel?", "recipient_id": "lead",
            "requested_at": "2026-07-01T12:20:00Z", "acknowledged_at": "2026-07-01T12:21:00Z",
            "answered_at": "2026-07-01T12:22:00Z",
        ])
        model.set("recipient", "lead")
        model.set("question", row.str("question"))
        model.set("_key", row.id)
        XCTAssertTrue(model.flush())
        for history: Record in [
            ["saved": true, "requests": [row]],
            ["requests": [row.adding(["answered_at": ""])]],
            ["requests": [row.adding(["id": "different"])]],
        ] {
            try model.reconcileMessages(history)
            XCTAssertEqual(model.field("question"), row.str("question"))
            XCTAssertEqual(try api.restore().drafts.obj(name).str("_key"), row.id)
        }
        try model.reconcileMessages(["requests": [row]])
        XCTAssertEqual(model.notice, LeadStrings.delivered)
        XCTAssertTrue(model.field("question").isEmpty)
        XCTAssertNil(try api.restore().drafts[name])
    }

    @MainActor func testWaitingForAReplyKeepsTheQuestionAndNavigationAvailable() async throws {
        let api = ServiceStub()
        let model = try await waitingModel(api)
        var paths = [String]()
        var departed = false
        var finished = false
        api.request = { url, _ in
            paths.append(url)
            try await waitForPoll { departed }
            finished = true
            throw URLError(.networkConnectionLost)
        }
        model.tick(20)
        try await waitForPoll { !paths.isEmpty }
        XCTAssertFalse(model.busy)
        XCTAssertEqual(model.notice, "Question sent")
        XCTAssertEqual(model.record.rows("requests").first?.str("status"), "sent")
        model.tick(40)
        model.go(.account)
        try await waitForPoll { model.route == Route(.account) }
        departed = true
        try await waitForPoll { finished && !model.busy }
        XCTAssertEqual(paths, ["/sessions/visit"])
        XCTAssertEqual(model.route, Route(.account))
        XCTAssertFalse(model.workspace.offline)
        XCTAssertTrue(model.record.rows("requests").isEmpty)
    }

    @MainActor func testCheckForReplyAdvancesToAcknowledgedThenAnsweredWithoutLosingOtherText() async throws {
        let api = ServiceStub()
        let model = try await waitingModel(api)
        model.set("question", "Separate draft")
        var checks = 0
        api.request = { [self] url, _ in
            if url == "/sessions/visit" { return visit }
            if url == "/jobs/job" { return order }
            XCTAssertEqual(url, path)
            checks += 1
            let row = checks == 1 ? answer.adding(["status": "acknowledged", "reply": ""]) : answer
            return ["active": true, "requests": [row]]
        }
        for (second, state) in [(20, "acknowledged"), (40, "answered")] {
            model.tick(second)
            try await waitForPoll { model.record.rows("requests").first?.str("status") == state && !model.busy }
            XCTAssertEqual(model.field("question"), "Separate draft")
        }
        XCTAssertFalse(model.waitingForReply)
        XCTAssertEqual(checks, 2)
        XCTAssertEqual(try model.workspace.cached(path).rows("requests").first?.str("reply"), "Confirm the label")
        XCTAssertTrue(model.workspace.queue.isEmpty)
    }

    @MainActor func testAReplyRefreshOnTheSameVisitTakesPriorityOverTheOldCheck() async throws {
        let api = ServiceStub()
        let model = try await waitingModel(api)
        var held = false
        var finished = false
        var release = false
        api.request = { [self] url, _ in
            if url == "/sessions/visit" { return visit }
            if url == "/jobs/job" { return order }
            XCTAssertEqual(url, path)
            if !held {
                held = true
                try await waitForPoll { release }
                finished = true
                return ["active": true, "requests": [answer.adding(["reply": "Earlier reply"])]]
            }
            return ["active": true, "requests": [answer]]
        }
        model.tick(20)
        try await waitForPoll { held }
        model.perform { try await model.load() }
        try await waitForPoll { !model.busy && !model.waitingForReply }
        release = true
        try await waitForPoll { finished }
        XCTAssertEqual(model.record.rows("requests").first?.str("reply"), "Confirm the label")
        XCTAssertEqual(try model.workspace.cached(path).rows("requests").first?.str("reply"), "Confirm the label")
    }

    @MainActor func testARefusalWhileCheckingForAReplyRemovesPreviouslyShownQuestions() async throws {
        let api = ServiceStub()
        let model = try await waitingModel(api)
        api.request = { [self] url, _ in
            if url == "/sessions/visit" { return visit }
            if url == "/jobs/job" { return order }
            throw ServiceError("Visit unavailable", status: 403)
        }
        model.tick(20)
        try await waitForPoll { !model.busy && !model.error.isEmpty }
        XCTAssertTrue(model.record.isEmpty)
        XCTAssertFalse(model.waitingForReply)
        XCTAssertTrue(model.signedIn)
    }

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
