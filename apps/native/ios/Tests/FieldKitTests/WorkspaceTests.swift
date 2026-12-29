import XCTest

@testable import FieldKit

final class ServiceStub: Transport {
    let origin = "https://field.example.test"
    let storage = TestStorage()
    var inspect: (String, String, Int) -> Void = { _, _, _ in }
    var request: (String, Record?) async throws -> Record = { _, _ in throw URLError(.notConnectedToInternet) }
    var stream: (String, Int, @MainActor (String) -> Void) async throws -> Void = { _, _, _ in
        XCTFail("Unexpected stream")
    }
    func follow(_ id: String, after: Int, token: String, progress: @escaping @MainActor (String) -> Void)
        async throws
    {
        XCTAssertEqual(token, "test")
        try await stream(id, after, progress)
    }
    func send(_ path: String, method: String, token: String, body: Record?, key: String, version: Int) async throws
        -> Record
    {
        XCTAssertEqual(token, "test")
        inspect(method, key, version)
        return try await request(path, body)
    }
    var fetch: (String, String) async throws -> Data = { _, _ in throw URLError(.unsupportedURL) }
    func download(_ address: String, token: String) async throws -> Data { try await fetch(address, token) }
    var put: (Data, Record) throws -> Void = { _, _ in throw URLError(.unsupportedURL) }
    func upload(_ data: Data, slot: Record) async throws { try put(data, slot) }
    @MainActor func restore(_ user: String = "tech", role: String = "tech") throws -> Workspace {
        try storage.save(
            "credentials",
            [
                "origin": origin, "token": "test", "expires_at": "2099-01-01T00:00:00Z",
                "tenant": ["id": "team"], "user": ["id": user, "role": role, "active": true] as Record,
            ])
        let workspace = Workspace(origin: origin, api: self, storage: storage)
        try workspace.restore()
        return workspace
    }
}

final class WorkspaceTests: XCTestCase {
    let symptom: Record = ["kind": "symptom", "id": "symptom", "seq": 1, "payload": ["text": "Noise"]]
    var visit: Record { ["id": "v", "job_id": "job", "status": "active", "events": [symptom]] }

    @MainActor func testLocalSafetyHoldSurvivesDiscardAndStaleServerRead() async throws {
        let service = ServiceStub()
        let work = try service.restore()
        try work.store("/sessions/v", visit)
        try work.enqueue([
            event(
                "v", "feedback", ["for_card_seq": 2, "reason": "unsafe_suggestion", "request_alternative": false])
        ])
        try work.discard("v")
        let again = try service.restore()
        service.request = { [self] _, _ in visit }
        let stale = try await again.get("/sessions/v")
        XCTAssertTrue(again.displayVisit(stale).rows("events").contains(where: safetyStop))
        XCTAssertFalse(
            again.displayVisit(stale.adding(["id": "different"])).rows("events").contains(where: safetyStop))
        let other = try service.restore("other")
        XCTAssertFalse(other.displayVisit(stale).rows("events").contains(where: safetyStop))
    }

    @MainActor func testIncompleteVisitGetsOneRecoveryRead() async throws {
        let service = ServiceStub()
        let work = try service.restore()
        var attempts = 0
        service.request = { [self] path, _ in
            XCTAssertEqual(path, "/sessions/v")
            attempts += 1
            let next: Record = ["id": "card", "seq": 2, "kind": "step_card", "payload": ["step_number": 1]]
            return visit.adding(["step_count": 2, "events": [symptom, next]])
        }
        let result = try await work.get("/sessions/v")
        XCTAssertTrue(missingStep(result))
        XCTAssertEqual(attempts, 2)
    }

    @MainActor func testUnrelatedReceiptsNeverClearOrPublishNotes() async throws {
        let service = ServiceStub()
        let workspace = try service.restore()
        let note = event("v", "note", ["text": "Check panel"])
        try workspace.enqueue([note])
        let answer = note.obj("body").adding(["seq": 2, "actor": "tech", "actor_user_id": "tech"])
        for response: Record in [
            answer.adding(["actor": "system"]), answer.adding(["actor_user_id": "another"]), answer,
        ] {
            service.request = { [self] _, _ in
                let body: Record = [
                    "session": visit, "event": response,
                    "card": [
                        "seq": response.str("actor_user_id") == "tech" && response.str("actor") == "tech" ? 2 : 3
                    ],
                ]
                return ["results": [["id": note.id, "status": 201, "body": body] as Record]]
            }
            try await workspace.sync()
            XCTAssertEqual(workspace.queue.first?.id, note.id)
            XCTAssertTrue(try workspace.cached("/sessions/v").isEmpty)
        }
    }

    @MainActor func testDeferredSpeechCannotStarveAnotherChange() async throws {
        let service = ServiceStub()
        let rows = (0..<101).map { _ in event("v", "audio", ["key": "test", "duration_ms": 1000]) }
        let w = try service.restore()
        let note = event("v", "note", ["text": "Typed follow-up"])
        try w.enqueue(rows + [note])
        var batches = 0
        service.request = { [self] path, body in
            batches += 1
            XCTAssertLessThan(batches, 7)
            let sent = body?.rows("mutations") ?? []
            XCTAssertFalse(sent.contains { $0["speech_after"] != nil })
            let results: [Record] = sent.map { item in
                if item.id == note.id {
                    return [
                        "id": note.id, "status": 201,
                        "body": [
                            "session": visit, "event": note.obj("body").adding(["seq": 103, "actor": "tech"]),
                        ],
                    ]
                }
                return [
                    "id": item.id, "status": 503,
                    "problem": ["code": "degraded", "degraded_features": ["typed_input"]] as Record,
                ]
            }
            return ["results": results]
        }
        try await w.sync()
        XCTAssertEqual(batches, 5)
        XCTAssertEqual(w.queue.count, 101)
        XCTAssertTrue(w.queue.allSatisfy { $0.int("speech_after") > 0 })
        XCTAssertTrue(sendable(w.queue).isEmpty)
        let more = event("v", "answer", ["text": "No"])
        XCTAssertEqual(sendable(w.queue + [more]).first?.id, more.id)
    }

    @MainActor func testHelpRetainsOnlyMyConfirmedAnswersUntilRefusal() async throws {
        let service = ServiceStub()
        let w = try service.restore()
        let path = "/sessions/v/help"
        let answer: Record = [
            "id": "reply", "requested_by": "tech", "session_id": "v", "status": "answered",
            "reply": "Check the serial",
        ]
        let items = [
            answer, answer.adding(["session_id": "other"]), answer.adding(["requested_by": "other"]),
            answer.adding(["status": "acknowledged"]), answer.adding(["reply": " "]),
        ]
        service.request = { _, _ in ["recipients": [["id": "lead"]], "active": true, "requests": items] }
        let online = try await w.get(path)
        XCTAssertTrue(online.flag("active"))
        for url in ["/help", "/help?offset=20", "/help/id", "/auth/sessions", "/jobs/job/follow-up"] {
            _ = try await w.get(url)
            XCTAssertTrue(try w.cached(url).isEmpty, url)
        }
        service.request = { _, _ in throw URLError(.notConnectedToInternet) }
        let saved = try await w.get(path)
        XCTAssertTrue(saved.flag("saved"))
        XCTAssertFalse(saved.flag("active"))
        XCTAssertTrue(saved.rows("recipients").isEmpty)
        XCTAssertEqual(saved.rows("requests").map(\.id), ["reply"])
        service.request = { _, _ in throw ServiceError("Access removed", status: 403) }
        do {
            _ = try await w.get("/jobs/job")
            XCTFail()
        } catch {}
        XCTAssertTrue(try w.cached(path).isEmpty)
    }

    @MainActor func testRecoverLostStartOnlyForReviewedUnit() async throws {
        let service = ServiceStub()
        let w = try service.restore()
        let original: Record = [
            "id": "job", "asset_id": "unit", "status": "open", "assigned_to": "tech", "version": 1,
        ]
        try w.store("/jobs/job", original)
        let first = diagnosisRequest("job", "unit", "Rattle", ["photo"], [:])
        XCTAssertEqual(first.id, diagnosisRequest("job", "unit", "Rattle", ["photo"], first).id)
        XCTAssertNotEqual(first.id, diagnosisRequest("job", "unit", "No power", ["photo"], first).id)
        XCTAssertNotEqual(first.id, diagnosisRequest("job", "unit2", "Rattle", ["photo"], first).id)
        let linked = original.adding(["session": visit.adding(["id": first.id])])
        service.request = { path, _ in
            if path == "/sessions" { throw URLError(.networkConnectionLost) }
            return linked
        }
        let opened = try await w.beginDiagnosis(first)
        XCTAssertEqual(opened, first.id)
        XCTAssertEqual(try w.cached("/jobs/job").obj("session").id, first.id)
        try w.store("/jobs/job", original)
        service.request = { path, _ in
            if path == "/sessions" { throw URLError(.networkConnectionLost) }
            return linked.adding(["asset_id": "another"])
        }
        do {
            _ = try await w.beginDiagnosis(first)
            XCTFail()
        } catch {}
    }

    @MainActor func testStreamInvalidatesOnlyVisibleVisit() async throws {
        let service = ServiceStub()
        let workspace = try service.restore()
        service.stream = { id, cursor, report in
            XCTAssertEqual(id, "v")
            XCTAssertEqual(cursor, 1)
            report("reading_pages")
        }
        service.request = { [self] path, _ in
            XCTAssertEqual(path, "/sessions/v")
            return visit.adding(["events": [symptom, ["kind": "error", "seq": 2] as Record]])
        }
        var stage = ""
        var log = [Int]()
        try await workspace.observeVisit("v", job: "job", initial: visit, progress: { stage = $0 }) {
            log.append($0.rows("events").count)
        }
        XCTAssertEqual(stage, "reading_pages")
        XCTAssertEqual(log, [1, 2])
        try await workspace.observeVisit("v", job: "wrong", initial: visit, progress: { _ in XCTFail() }) { _ in
            XCTFail()
        }
    }

    @MainActor func testSaveBeforeAckAndKeepSafetyStopOnRestart() async throws {
        let service = ServiceStub()
        let w = try service.restore()
        try w.store("/sessions/v", visit)
        let row = event("v", "skip", ["for_card_seq": 2, "reason": "unsafe"])
        try w.enqueue([row])
        let answer = row.obj("body").adding(["seq": 3, "actor": "tech"])
        service.request = { [self] path, _ in
            XCTAssertEqual(path, "/sync")
            let body: Record = ["session": visit, "event": answer]
            return ["results": [["id": row.id, "status": 201, "body": body] as Record]]
        }
        try await w.sync()
        XCTAssertTrue(w.queue.isEmpty)
        service.request = { _, _ in throw URLError(.notConnectedToInternet) }
        let restarted = try service.restore()
        let data = try await restarted.get("/sessions/v")
        XCTAssertTrue(data.rows("events").contains(where: safetyStop))
        XCTAssertTrue(restarted.offline)
    }

    @MainActor func testUnsupportedVersionFreezesReplayAcrossRestarts() async throws {
        let service = ServiceStub()
        let first = try service.restore()
        try first.enqueue([event("v", "note", ["text": "Before update"])])
        let profile = first.profile
        service.request = { _, _ in throw ServiceError("Update required", status: 426) }
        do {
            try await first.sync()
            XCTFail()
        } catch {}
        let restarted = Workspace(origin: service.origin, api: service, storage: service.storage)
        try restarted.restore()
        XCTAssertTrue(restarted.updateRequired)
        var requests = 0
        service.request = { path, _ in
            requests += 1
            XCTAssertEqual(path, "/me")
            return profile
        }
        try? await restarted.sync()
        XCTAssertEqual(requests, 0)
        XCTAssertEqual(restarted.queue.count, 1)
        try await restarted.refreshAccount()
        XCTAssertFalse(restarted.updateRequired)
        XCTAssertEqual(requests, 1)
    }

    @MainActor func testRespectServerRetryDelayEvenAfterRestore() async throws {
        let service = ServiceStub()
        let first = try service.restore()
        let original = event("v", "note", ["text": "waiting"])
        try first.enqueue([original])
        var calls = 0
        service.request = { _, _ in
            calls += 1
            throw ServiceError("Rate limit", status: 429, retryAfter: 120)
        }
        do {
            try await first.sync()
            XCTFail()
        } catch {}
        let restart = try service.restore()
        try await restart.sync()
        XCTAssertEqual(calls, 1)
        XCTAssertEqual(restart.queue.first?.id, original.id)
        XCTAssertTrue((115...120).contains(restart.retryIn()))
    }

    @MainActor func testIsolationAndRevocation() async throws {
        let service = ServiceStub()
        let w = try service.restore()
        try w.saveDraft("draft", fields: ["note": "synthetic"])
        try w.store("/sessions/v", visit)
        try w.enqueue([event("v", "note", ["text": "Test"])])
        service.request = { _, _ in throw ServiceError("Expired", status: 401) }
        do {
            _ = try await w.get("/sessions/v")
            XCTFail()
        } catch {}
        XCTAssertFalse(w.signedIn)
        let next = try service.restore("other")
        XCTAssertTrue(next.queue.isEmpty)
        XCTAssertTrue(next.drafts.isEmpty)
        let restored = try service.restore()
        XCTAssertEqual(restored.queue.count, 1)
        XCTAssertEqual(restored.drafts.obj("draft").str("note"), "synthetic")
        XCTAssertTrue(try restored.cached("/sessions/v").isEmpty)
        _ = try await restored.signOut()
        XCTAssertTrue(try service.restore().queue.isEmpty)
    }
}
