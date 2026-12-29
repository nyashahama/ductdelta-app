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

    func testInterruptedLegacySendsKeepTheirReceiptStateAndSaveTime() throws {
        let saved = "2026-03-04T13:02:51Z"
        let send: Record = [
            "id": changeID, "resource_id": job, "method": "POST", "path": "/v1/jobs",
            "status": "pending", "body_json": "{}", "created_at": saved,
        ]
        for (status, retries, expected) in [
            ("pending", "0", false), ("syncing", "0", true), ("pending", "1", true),
            ("needs_attention", "2", false),
        ] {
            let item = send.adding(["status": status, "attempts": retries])
            let queued = try XCTUnwrap(EarlierWork([item], []).changes.first)
            XCTAssertEqual(queued.flag("awaiting_confirmation"), expected)
            XCTAssertEqual(queued.str("queued_at"), saved)
            XCTAssertNil(wireMutation(queued)["queued_at"])
        }
    }

    func testReadOnlySpecificUploadRefusalsFromTheEarlierOutbox() throws {
        let expired = row.adding([
            "status": "needs_attention", "last_status_code": "404", "last_error": "upload_not_found: private",
        ])
        func imported(_ item: Record) throws -> Record {
            try XCTUnwrap(EarlierWork([item], []).changes.first)
        }
        let held = try imported(expired)
        XCTAssertFalse(held.str("capture_issue").isEmpty)
        XCTAssertFalse(held.str("error").contains("private"))
        XCTAssertNil(held["last_error"])
        XCTAssertNil(try imported(expired.adding(["last_error": "not_found: upload_not_found:"]))["capture_issue"])
        let missing: Record = [
            "id": changeID, "resource_id": job, "method": "POST", "path": "/v1/assets",
            "status": "needs_attention", "last_status_code": "410", "last_error": "file_missing: file",
            "body_json": #"{"id":"\#(uuid7())","nameplate_photo_key":"unclaimed"}"#,
        ]
        let lost = try imported(missing)
        XCTAssertFalse(lost.str("capture_issue").isEmpty)
        XCTAssertEqual(captureKey(lost), "unclaimed")
        XCTAssertNil(try imported(missing.adding(["last_error": "file_missing-ish: file"]))["capture_issue"])
        let refused = expired.adding([
            "path": "/v1/sessions/" + job + "/events", "last_status_code": "409",
            "last_error": "invalid_transition: private", "uploaded_key": "remote",
            "body_json": #"{"id":"\#(changeID)","kind":"photo","payload":{"v":1,"key":"remote"}}"#,
        ])
        XCTAssertFalse(try imported(refused).str("capture_issue").isEmpty)
        XCTAssertNil(try imported(refused.adding(["id": uuid7()]))["capture_issue"])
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
