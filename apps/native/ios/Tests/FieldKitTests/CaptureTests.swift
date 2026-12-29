import XCTest

@testable import FieldKit

final class CaptureTests: XCTestCase {
    @MainActor func testNameplateSurvivesRelaunchAndTransfersFromDraftToQueue() async throws {
        let service = ServiceStub()
        let route = Route(.identify, "job", "", 1)
        let work = try service.restore()
        let bytes = Data("label".utf8)
        let fields = try work.stageNameplate(route.draft, fields: ["site": "Hall", "plate": "old"], bytes: bytes)
        XCTAssertEqual(fields["site"], "Hall")
        XCTAssertNil(fields["plate"])
        let restored = try service.restore()
        let row = change("job", "/assets", ["id": "a"])
        let draft = restored.drafts.obj(route.draft)
        let file = draft.str("_plate")
        XCTAssertFalse(file.isEmpty)
        XCTAssertEqual(try restored.stagedMedia(file), bytes)
        try restored.enqueue([row], draft: route.draft)
        XCTAssertNil(try restored.stagedMedia(file))
        XCTAssertNil(restored.drafts[route.draft])
        XCTAssertEqual(try restored.capture(row), bytes)
        try restored.discard("job")
        XCTAssertNil(try restored.capture(row))
        let next = try restored.stageNameplate(route.draft, fields: [:], bytes: bytes)
        try restored.saveDraft(route.draft, fields: nil)
        XCTAssertNil(try restored.stagedMedia(next["_plate"] ?? ""))
    }

    @MainActor func testRenewOnlyExpiredNameplateAndPreserveIdentity() async throws {
        let service = ServiceStub()
        let job = uuid7()
        let asset = uuid7()
        let work = try service.restore()
        let base: Record = ["id": job, "version": 2, "assigned_to": "tech", "status": "open"]
        try work.store("/jobs/" + job, base)
        let unit: Record = [
            "id": asset, "manufacturer_text": "Blue", "model_text": "FX", "site_id": "s",
            "nameplate_photo_key": "old",
        ]
        let original = change(job, "/assets", unit).adding(["input": ["secret": "local"]])
        let link = change(job, "/jobs/" + job, ["asset_id": asset], method: "PATCH", version: 2)
            .adding(["unit_preview": unit])
        let bytes = Data("new capture".utf8)
        try work.enqueueWithCapture([original, link], row: original.id, bytes: bytes, kind: "photo")
        var calls = 0
        service.put = { data, slot in
            XCTAssertEqual(data, bytes)
            XCTAssertEqual(slot.str("key"), "new")
        }
        service.request = { path, body in
            if path == "/uploads" {
                XCTAssertEqual(body?.str("kind"), "photo")
                XCTAssertEqual(body?.int("bytes"), bytes.count)
                return ["key": "new"]
            }
            XCTAssertEqual(path, "/sync")
            calls += 1
            let sent = try XCTUnwrap(body?.rows("mutations").first)
            XCTAssertEqual(body?.rows("mutations").map(\.id), [original.id, link.id])
            XCTAssertEqual(body?.rows("mutations").last?.str("if_match"), link.str("if_match"))
            XCTAssertEqual(sent.id, original.id)
            XCTAssertEqual(sent.str("idempotency_key"), original.str("idempotency_key"))
            XCTAssertEqual(sent.obj("body").str("nameplate_photo_key"), calls == 1 ? "old" : "new")
            XCTAssertNil(sent.obj("body")["payload"])
            for key in ["blob", "input", "unit_preview", "status", "error", "capture_issue"] {
                XCTAssertNil(sent[key])
            }
            if calls == 1 {
                return [
                    "results": [
                        ["id": original.id, "status": 404, "problem": ["code": "upload_not_found"]] as Record,
                        ["id": link.id, "status": 424] as Record,
                    ]
                ]
            }
            return [
                "results": [
                    ["id": original.id, "status": 201, "body": sent.obj("body").adding(["version": 1])] as Record,
                    ["id": link.id, "status": 200, "body": base.adding(["asset_id": asset, "version": 3])]
                        as Record,
                ]
            ]
        }
        try await work.sync()
        XCTAssertNil(work.queue.first?.obj("body")["nameplate_photo_key"])
        let restored = try service.restore()
        XCTAssertNil(try restored.capture(original))
        XCTAssertEqual(try restored.capture(try XCTUnwrap(restored.queue.first)), bytes)
        try await restored.sync()
        XCTAssertEqual(calls, 1, "A restart or automatic replay must wait for review")
        XCTAssertEqual(restored.queue.first?.int("status"), 404)
        try restored.retry(original.id)
        try await restored.sync()
        XCTAssertEqual(calls, 2)
        XCTAssertTrue(restored.queue.isEmpty)
        XCTAssertNil(try restored.capture(original))
    }

    @MainActor func testUnavailablePhotoBlocksOnlyItsGroup() async throws {
        let service = ServiceStub()
        let work = try service.restore()
        let job = uuid7()
        let missing = event("v", "photo", [:]).adding(["blob": "photo"])
        let other = change(job, "/jobs", ["id": job, "reported_fault": "Noise"])
        try work.enqueue([missing, event("v", "note", ["text": "same group"]), other])
        service.request = { path, body in
            XCTAssertEqual(path, "/sync")
            XCTAssertEqual(body?.rows("mutations").map(\.id), [other.id])
            return [
                "results": [
                    [
                        "id": other.id, "status": 201,
                        "body": other.obj("body").adding(["version": 1, "status": "open"]),
                    ] as Record
                ]
            ]
        }
        try await work.sync()
        XCTAssertEqual(work.queue.count, 2)
        XCTAssertTrue(work.queue.first?.str("error").contains("unavailable") == true)
        XCTAssertTrue(sendable(work.queue).isEmpty)
    }
}
