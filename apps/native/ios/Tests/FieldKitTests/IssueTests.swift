import XCTest

@testable import FieldKit

final class IssueTests: XCTestCase {
    let route = Route(.start, "job", "unit", 3)
    let job: Record = ["id": "job", "status": "open", "assigned_to": "tech", "asset_id": "unit", "version": 3]
    let audio = Data([4, 8]), photo = Data([7, 9])

    @MainActor func testFailedTranscriptionReusesUploadAndNeedsReview() async throws {
        let api = ServiceStub()
        let w = try api.restore()
        try w.store(route.path, job)
        _ = try w.stageMedia(route.draft, fields: ["symptom": "Typed first"], bytes: audio, key: "issueAudio")
        var uploads = 0
        var attempts = 0
        api.put = { [self] bytes, _ in
            uploads += 1
            XCTAssertEqual(bytes, audio)
        }
        api.request = { path, body in
            if path == "/uploads" { return ["key": "voice"] }
            XCTAssertEqual(path, "/jobs/job/symptom-transcript")
            XCTAssertEqual(body?.str("audio_key"), "voice")
            attempts += 1
            if attempts == 1 { throw URLError(.timedOut) }
            return ["text": " fan stopped "]
        }
        do {
            try await w.transcribeIssue(route)
            XCTFail()
        } catch is URLError {}
        let restored = try api.restore()
        XCTAssertEqual(restored.drafts.obj(route.draft).str("pendingAudio"), "voice")
        try await restored.transcribeIssue(route)
        let fields = restored.drafts.obj(route.draft)
        XCTAssertEqual(uploads, 1)
        XCTAssertEqual(fields.str("symptom"), "Typed first")
        XCTAssertEqual(fields.str("transcript"), "fan stopped")
        XCTAssertTrue(fields.str("issueAudio").isEmpty)
        do {
            _ = try await restored.sendIssue(route, "Typed first") { _ in }
            XCTFail()
        } catch let e as ServiceError { XCTAssertTrue(e.message.contains("recording")) }
    }

    @MainActor func testPhotoOrderRestartAndLostStartKeepIdentity() async throws {
        let api = ServiceStub()
        let w = try api.restore()
        try w.store(route.path, job)
        var fields = ["symptom": "Fan stopped"]
        for value: UInt8 in [1, 2, 3] { fields = try w.stageIssuePhoto(route, fields, Data([value])) }
        fields = removingPhoto(fields, "issuePhoto1")
        fields = try w.stageIssuePhoto(route, fields, Data([4]))
        var uploads = [UInt8]()
        var ids = [String]()
        var slots = 0
        api.put = { bytes, _ in uploads.append(bytes[0]) }
        api.request = { path, body in
            if path == "/uploads" {
                slots += 1
                return ["key": "k" + String(slots)]
            }
            if path == "/sessions", let body {
                ids.append(body.id)
                XCTAssertEqual(body.strings("photo_keys"), ["k1", "k2", "k3"])
                if ids.count == 2 { return ["session": ["id": body.id, "job_id": "job", "status": "active"]] }
            }
            throw URLError(.timedOut)
        }
        do {
            _ = try await w.sendIssue(route, "Fan stopped") { _ in }
            XCTFail()
        } catch is URLError {}
        let restored = try api.restore()
        let attempt = try await restored.sendIssue(route, "Fan stopped") { _ in }
        XCTAssertEqual(uploads, [1, 3, 4])
        XCTAssertEqual(ids, [attempt.id, attempt.id])
        XCTAssertEqual(attempt.received, attempt.id)
    }

    @MainActor func testStoppedSendingKeepsOnlyCompletedKeysAndCannotStartVisit() async throws {
        let api = ServiceStub()
        let w = try api.restore()
        try w.store(route.path, job)
        let first = try w.stageIssuePhoto(route, ["symptom": "Noise"], photo)
        let second = try w.stageIssuePhoto(route, first, audio)
        var issued = 0
        api.put = { _, _ in }
        api.request = { path, _ in
            XCTAssertEqual(path, "/uploads")
            issued += 1
            return ["key": "ready"]
        }
        do {
            _ = try await w.sendIssue(route, "Noise") { progress in
                if progress == "Sending photo 2 of 2" { throw CancellationError() }
            }
            XCTFail()
        } catch is CancellationError {}
        let resumed = try api.restore()
        XCTAssertEqual(issued, 1)
        XCTAssertEqual(resumed.issueFields(route)["issuePhoto0"], "ready")
        XCTAssertNil(resumed.issueFields(route)["issuePhoto1"])
        XCTAssertNil(resumed.issueFields(route)["_attempt"])
        XCTAssertEqual(try resumed.stagedMedia(second["_issuePhoto1"] ?? ""), audio)
    }

    @MainActor func testMissingSecondPhotoPreservesEntireDraft() async throws {
        let api = ServiceStub()
        let w = try api.restore()
        let first = try w.stageIssuePhoto(route, ["symptom": "Noise"], photo)
        var fields = try w.stageIssuePhoto(route, first, audio)
        fields["_issuePhoto1"] = uuid7()
        try w.saveDraft(route.draft, fields: fields)
        let visit: Record = ["id": "v", "job_id": "job", "status": "active"]
        XCTAssertThrowsError(try w.addObservations(route, visit, "Noise"))
        XCTAssertTrue(w.queue.isEmpty)
        XCTAssertEqual(w.issueFields(route), fields)
        XCTAssertEqual(try w.stagedMedia(first["_issuePhoto0"] ?? ""), photo)
    }

    @MainActor func testAdditionalObservationsMoveAsOneChangeSetAndSkipSharedPhotos() async throws {
        let api = ServiceStub()
        let w = try api.restore()
        var fields = try w.stageIssuePhoto(route, ["symptom": "Noise"], photo)
        fields["issuePhoto0"] = "shared"
        fields = try w.stageIssuePhoto(route, fields, audio)
        fields["issuePhoto1"] = "ready"
        _ = try w.stageIssuePhoto(route, fields, photo)
        let prior: Record = ["kind": "symptom", "payload": ["text": "Old", "photo_keys": ["shared"]] as Record]
        let visit: Record = ["id": "v", "job_id": "job", "status": "active", "events": [prior]]
        let rows = try w.addObservations(route, visit, "Noise")
        XCTAssertEqual(rows.count, 3)
        let restored = try api.restore()
        XCTAssertNil(restored.drafts[route.draft])
        XCTAssertEqual(restored.queue.map { $0.obj("body").str("kind") }, ["note", "photo", "photo"])
        guard rows.count == 3 else { return }
        XCTAssertEqual(captureKey(rows[1]), "ready")
        XCTAssertEqual(try restored.capture(rows[1]), audio)
        XCTAssertEqual(try restored.capture(rows[2]), photo)
    }
}
