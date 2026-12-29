import XCTest

@testable import FieldKit

final class AttachmentReceiptTests: XCTestCase {
    func testObservationRequiresTheSubmittedPayload() {
        // Earlier Expo observations omit client_created_at and standalone photos omit the caption and card.
        func accepted(_ kind: String, _ submitted: Record, _ returned: Record?) -> Bool {
            let body: Record = ["id": "observation", "kind": kind, "payload": submitted]
            let row = change("visit", "/sessions/visit/events", body)
            var received = body.adding(["actor": "tech", "seq": 5])
            received["payload"] = returned
            return validReceipt(
                row, ["session": ["id": "visit", "status": "active", "job_id": "job"], "event": received])
        }
        let note: Record = ["v": 1, "text": "Fan off"]
        let photo: Record = ["v": 1, "key": "panel"]
        let audio: Record = ["v": 1, "key": "clip", "duration_ms": 2300, "for_card_seq": 2]
        for (kind, body) in [("note", note), ("photo", photo), ("audio", audio)] {
            XCTAssertTrue(accepted(kind, body, body))
            XCTAssertFalse(accepted(kind, body, nil))
            XCTAssertFalse(accepted(kind, body, body.adding(["v": 2])))
            XCTAssertFalse(accepted(kind, ["v": 1], ["v": 1]))
        }
        XCTAssertFalse(accepted("note", note, note.adding(["text": "Fan on"])))
        XCTAssertFalse(accepted("photo", photo, photo.adding(["key": "other"])))
        XCTAssertFalse(accepted("photo", photo.adding(["caption": "Panel"]), photo))
        XCTAssertFalse(accepted("photo", photo, photo.adding(["for_card_seq": "2"])))
        let local = photo.adding(["key": "local://pending"])
        XCTAssertFalse(accepted("photo", local, local))
        XCTAssertFalse(accepted("audio", audio, audio.adding(["key": "other"])))
        XCTAssertFalse(accepted("audio", audio, audio.adding(["duration_ms": 2301])))
        XCTAssertFalse(accepted("audio", audio, audio.adding(["duration_ms": "2300"])))
        XCTAssertFalse(accepted("audio", audio, audio.adding(["for_card_seq": 3])))
    }

    func testNameplateReceiptMustConfirmTheUpload() {
        let asset: Record = ["id": "asset", "site_id": "site", "model_text": "FX"]
        let withPhoto = asset.adding(["nameplate_photo_key": "plate"])
        let row = change("job", "/assets", withPhoto)
        XCTAssertFalse(validReceipt(row, asset.adding(["version": 1])))
        XCTAssertFalse(validReceipt(row, asset.adding(["version": 1, "nameplate_photo_key": "other"])))
        XCTAssertTrue(validReceipt(row, withPhoto.adding(["version": 1])))
        XCTAssertTrue(
            validReceipt(
                change("job", "/assets", asset), asset.adding(["version": 1, "nameplate_photo_key": NSNull()])))
    }

    @MainActor func testOnlyConfirmedCapturesAreReleasedAndRetryReusesUpload() async throws {
        let service = ServiceStub()
        let work = try service.restore()
        let files = try XCTUnwrap(profileScope(work.origin, work.profile)) + "\nfiles\n"
        let photo = event("v", "photo", ["caption": "Panel"])
        let audio = event("v", "audio", ["duration_ms": 2400])
        for row in [photo, audio] {
            let kind = row.obj("body").str("kind")
            try work.enqueueWithCapture([row], row: row.id, bytes: Data(kind.utf8), kind: kind)
        }
        var uploads = 0
        var attempts = 0
        service.put = { _, _ in uploads += 1 }
        service.request = { path, body in
            if path == "/uploads" { return ["key": "stored-" + (body?.str("kind") ?? "")] }
            XCTAssertEqual(path, "/sync")
            attempts += 1
            let sent = try XCTUnwrap(body?.rows("mutations"))
            XCTAssertEqual(sent.map(\.id), attempts == 1 ? [photo.id, audio.id] : [photo.id])
            let results = sent.map { row -> Record in
                let isPhoto = row.id == photo.id
                XCTAssertEqual(captureKey(row), isPhoto ? "stored-photo" : "stored-audio")
                var event = row.obj("body").adding(["seq": isPhoto ? 2 : 3, "actor": "tech"])
                if isPhoto && attempts == 1 { event["payload"] = event.obj("payload").adding(["key": "other"]) }
                let receipt: Record = ["session": ["id": "v", "job_id": "j", "status": "active"], "event": event]
                return ["id": row.id, "status": 201, "body": receipt]
            }
            return ["results": results]
        }
        try await work.sync()
        let restored = try service.restore()
        XCTAssertEqual(restored.queue.map(\.id), [photo.id])
        XCTAssertEqual(try restored.capture(photo), Data("photo".utf8))
        XCTAssertNil(service.storage.read(files + audio.id))
        XCTAssertEqual(try restored.cached("/sessions/v").rows("events").map(\.id), [audio.obj("body").id])
        try await restored.sync()
        XCTAssertEqual(uploads, 2)
        XCTAssertEqual(attempts, 2)
        XCTAssertTrue(restored.queue.isEmpty)
        XCTAssertNil(service.storage.read(files + photo.id))
        XCTAssertEqual(
            try restored.cached("/sessions/v").rows("events").map(\.id),
            [photo.obj("body").id, audio.obj("body").id])
    }
}
