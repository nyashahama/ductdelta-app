import XCTest

@testable import FieldKit

final class EarlierTests: XCTestCase {
    let owner = "#https%3A%2F%2Ffield.example.test#tech"
    let job = uuid7(), changeID = uuid7(), image = uuid7() + ".jpg"
    var row: Record {
        [
            "id": changeID, "seq": "4", "resource_id": job, "method": "POST", "path": "/v1/assets",
            "status": "syncing",
            "body_json": #"{"id":"\#(uuid7())","model_text":"AR","nameplate_photo_key":"local://jpg"}"#,
            "local_uri": "file:///old/Documents/pending/" + image, "local_ref": "local://jpg", "kind": "photo",
            "bytes": "14", "content_type": "image/jpeg",
        ]
    }

    func testScopedOwnerAndIdentity() throws {
        XCTAssertEqual(earlierOwner("https://field.example.test", "tech"), owner)
        let work = try EarlierWork([row], [])
        let queued = try XCTUnwrap(work.changes.first)
        XCTAssertEqual(queued.id, changeID)
        XCTAssertEqual(queued.str("resource_id"), job)
        XCTAssertEqual(queued.str("blob"), "photo")
        XCTAssertEqual(work.files[changeID]?.name, image)
        XCTAssertNil(queued["idempotency_key"])
        XCTAssertNil(queued["error"])
        XCTAssertNil(queued["local_uri"])
        XCTAssertNil(queued.obj("body")["nameplate_photo_key"])
        let event = row.adding([
            "path": "/v1/sessions/" + job + "/events", "idempotency_key": changeID,
            "body_json": #"{"kind":"photo","payload":{"key":"uploaded"}}"#, "uploaded_key": "uploaded",
            "status": "needs_attention", "last_status_code": "409",
        ])
        let waiting = try XCTUnwrap(EarlierWork([event], []).changes.first)
        XCTAssertEqual(captureKey(waiting), "uploaded")
        XCTAssertEqual(waiting.str("idempotency_key"), changeID)
        XCTAssertEqual(waiting.int("status"), 409)
        XCTAssertTrue(sendable([waiting]).isEmpty)
    }

    func testRejectsMismatchedPathsAndAttachmentsBeforeCopying() {
        for value: Record in [
            ["local_uri": "pending/../" + image], ["local_uri": "file:///tmp/" + image],
            ["local_uri": "pending/wrong.jpg"],
            ["kind": "audio"], ["bytes": "-1"], ["bytes": "9999999999"], ["uploaded_key": "wrong"],
            ["path": "/v1/auth/sign-out"],
            ["path": "/v1/sessions/" + uuid7() + "/events"], ["method": "DELETE"], ["body_json": "{"],
            ["id": "bad"],
        ] {
            XCTAssertThrowsError(try EarlierWork([row.adding(value)], []))
        }
        XCTAssertThrowsError(try EarlierWork([row, row], []))
    }
}
