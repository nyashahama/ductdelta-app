import XCTest

@testable import FieldKit

final class RefusedEventTests: XCTestCase {
    @MainActor func testDiscardStaleAnswerKeepsPhotoAndNoteThroughRelaunchAndReplay() async throws {
        let api = ServiceStub()
        let work = try api.restore()
        let draft = Route(.visit, "v", "job").draft
        let answer = event("v", "answer", ["for_card_seq": 2, "text": "No"])
        let photo = event("v", "photo", ["caption": "Panel"])
        let note = event("v", "note", ["text": "Private"])
        let bytes = Data("panel".utf8)
        try work.enqueueWithCapture([answer, photo, note], row: photo.id, bytes: bytes, kind: "photo")
        try work.saveDraft(draft, fields: ["note": "Unfinished"])
        api.put = { data, _ in XCTAssertEqual(data, bytes) }
        api.request = { path, body in
            if path == "/uploads" { return ["key": "panel"] }
            let sent = try XCTUnwrap(body?.rows("mutations"))
            XCTAssertEqual(sent.map(\.id), [answer.id, photo.id, note.id])
            return ["results": sent.map { ["id": $0.id, "status": $0.id == answer.id ? 409 : 424] as Record }]
        }
        try await work.sync()
        XCTAssertTrue(sendable(work.queue).isEmpty)
        let review = try XCTUnwrap(work.refusedEvent(work.queue[0]))
        try work.discardRefusedEvent(review)
        XCTAssertThrowsError(try work.discardRefusedEvent(review))
        let again = try api.restore()
        XCTAssertEqual(again.queue.map(\.id), [photo.id, note.id])
        XCTAssertEqual(try again.capture(photo), bytes)
        XCTAssertEqual(again.drafts.obj(draft).str("note"), "Unfinished")
        api.request = { path, body in
            XCTAssertEqual(path, "/sync")
            let sent = try XCTUnwrap(body?.rows("mutations"))
            XCTAssertEqual(sent.map(\.id), [photo.id, note.id])
            XCTAssertEqual(captureKey(sent[0]), "panel")
            XCTAssertEqual(sent[1].obj("body").obj("payload").str("text"), "Private")
            let results = sent.enumerated().map { i, row -> Record in
                let saved = row.obj("body").adding(["seq": 4 + i, "actor": "tech"])
                let receipt: Record = [
                    "session": ["id": "v", "job_id": "job", "status": "active"], "event": saved,
                ]
                return ["id": row.id, "status": 201, "body": receipt]
            }
            return ["results": results]
        }
        try await again.sync()
        XCTAssertTrue(again.queue.isEmpty)
        XCTAssertEqual(again.drafts.obj(draft).str("note"), "Unfinished")
    }

    @MainActor func testOnlyReviewedFileIsRemovedAndOnlyItsHeldObservationsResume() async throws {
        let api = ServiceStub()
        let work = try api.restore()
        let rejected: Record = ["status": 409, "error": "Changed"]
        let held: Record = ["status": 424, "error": "Held"]
        let photo = event("v", "photo", ["key": "old"]).adding(rejected)
        let audio = event("v", "audio", ["duration_ms": 1300]).adding(held)
        let other = event("w", "note", ["text": "Other"]).adding(held)
        let next = event("v", "note", ["text": "Check"]).adding(rejected)
        let last = event("v", "note", ["text": "Later"]).adding(held)
        try work.enqueueWithCapture([photo, other], row: photo.id, bytes: Data([1]), kind: "photo")
        try work.enqueueWithCapture([audio, next, last], row: audio.id, bytes: Data([2]), kind: "audio")
        try work.discardRefusedEvent(XCTUnwrap(work.refusedEvent(work.queue[0])))
        let again = try api.restore()
        let files = try XCTUnwrap(profileScope(work.origin, work.profile)) + "\nfiles\n"
        XCTAssertNil(api.storage.read(files + photo.id))
        XCTAssertEqual(try again.capture(audio), Data([2]))
        XCTAssertEqual(again.queue.map(\.id), [other.id, audio.id, next.id, last.id])
        XCTAssertEqual(again.queue.map { $0.int("status") }, [424, 0, 409, 424])
        XCTAssertEqual(sendable(again.queue).map(\.id), [audio.id])
    }

    @MainActor func testConfirmationRechecksOwnerLoginRefusalAndDependencies() async throws {
        let api = ServiceStub()
        let work = try api.restore()
        let answer = event("v", "answer", ["for_card_seq": 2, "text": "No"])
        let refused = answer.adding(["status": 422, "error": "Check"])
        try work.enqueue([refused])
        let review = try XCTUnwrap(work.refusedEvent(refused))
        let other = try api.restore("other")
        try other.enqueue([refused])
        XCTAssertThrowsError(try other.discardRefusedEvent(review))
        let again = try api.restore()
        try again.restore()
        XCTAssertThrowsError(try again.discardRefusedEvent(review))
        let current = try XCTUnwrap(again.refusedEvent(refused))
        try again.retry(answer.id)
        XCTAssertThrowsError(try again.discardRefusedEvent(current))
        XCTAssertEqual(again.queue.map(\.id), [answer.id])
        XCTAssertNil(again.refusedEvent(again.queue[0]))
        for dependent in [
            event("v", "correction", ["corrects_event_id": answer.obj("body").id]),
            event("v", "correction", ["expected_result_id": answer.obj("body").id]),
            change("v", "/sessions/v/close", [:]), event("v", "photo", ["for_card_seq": 2]),
        ] {
            let queued = try ServiceStub().restore()
            try queued.enqueue([refused])
            let pending = try XCTUnwrap(queued.refusedEvent(refused))
            try queued.enqueue([dependent])
            XCTAssertThrowsError(try queued.discardRefusedEvent(pending))
            XCTAssertNil(queued.refusedEvent(refused))
            XCTAssertEqual(queued.queue.map(\.id), [refused.id, dependent.id])
        }
    }

    @MainActor func testRecheckRejectsOtherOperationsAndActiveSync() async throws {
        let api = ServiceStub()
        let work = try api.restore()
        let note = event("v", "note", ["text": "Keep"])
        let refused = note.adding(["status": 409, "error": "Changed"])
        for row in [
            note, refused.adding(["status": 424]), refused.adding(["method": "PATCH"]),
            refused.adding(["path": "/v1/assets"]), refused.adding(["resource_id": "other"]),
        ] {
            let invalid = try ServiceStub().restore()
            try invalid.enqueue([row])
            XCTAssertNil(invalid.refusedEvent(row))
        }
        try work.enqueue([refused, event("other", "note", ["text": "Unrelated"])])
        let review = try XCTUnwrap(work.refusedEvent(refused))
        api.request = { _, _ in
            XCTAssertThrowsError(try work.discardRefusedEvent(review))
            return ["results": []]
        }
        try await work.sync()
        XCTAssertEqual(work.queue.first?.id, refused.id)
    }

    @MainActor func testSafetyHoldAndExactReadingDraftSurviveSingleDiscard() async throws {
        let api = ServiceStub()
        let work = try api.restore()
        let key = Route(.reading, "v", "job", 2).draft
        let unsafe = event("v", "skip", ["for_card_seq": 2, "reason": "unsafe"]).adding([
            "status": 409, "error": "Changed",
        ])
        let note = event("v", "note", ["text": "Keep"])
        try work.saveDraft(key, fields: ["reading": "20.00", "unit": "degC"])
        try work.enqueue([unsafe], draft: Route(.visit, "v", "job").draft)
        try work.enqueue([note])
        try work.discardRefusedEvent(XCTUnwrap(work.refusedEvent(work.queue[0])))
        let again = try api.restore()
        XCTAssertEqual(again.drafts.obj(key).str("reading"), "20.00")
        XCTAssertTrue(again.displayVisit(["id": "v"]).rows("events").contains(where: safetyStop))
        XCTAssertEqual(again.queue.map(\.id), [note.id])
    }
}
