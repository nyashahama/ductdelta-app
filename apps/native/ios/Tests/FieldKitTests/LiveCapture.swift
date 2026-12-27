import XCTest

@testable import FieldKit

extension LiveTests {
    // The disposable server has no object for this syntactically valid key.
    // Its response should be identical to one following an upload sweep.
    @MainActor func expiredPhotos(_ field: Workspace, _ visit: String, _ photo: Data) async throws {
        let prefix = "t/" + field.profile.obj("tenant").id + "/uploads/"
        let shot = event(visit, "photo", ["caption": "Control enclosure", "key": prefix + uuid7()])
        try field.enqueueWithCapture([shot], row: shot.id, bytes: photo, kind: "photo")
        try await field.sync()
        let refused = try XCTUnwrap(field.queue.first)
        XCTAssertEqual(refused.int("status"), 404)
        XCTAssertTrue(captureKey(refused).isEmpty)
        XCTAssertEqual(try field.capture(refused), photo)
        let review = try XCTUnwrap(field.queueReview(visit))
        XCTAssertEqual(review.retryID, shot.id)
        try await field.sync()
        XCTAssertEqual(field.queueReview(visit), review)
        try await field.retryCapture(review)
        try await field.sync()
        XCTAssertTrue(field.queue.isEmpty, field.queue.first?.str("error") ?? "Missing photo response")
        let events = try await field.get("/sessions/" + visit).rows("events").filter {
            $0.id == shot.obj("body").id
        }
        XCTAssertEqual(events.count, 1)
        XCTAssertEqual(events.first?.obj("payload").str("caption"), "Control enclosure")
        XCTAssertNil(try field.capture(refused))

        let job = uuid7()
        let site = uuid7()
        let asset = uuid7()
        let body: Record = [
            "id": asset, "manufacturer_text": "Synthetic", "model_text": "Q2", "serial": "ZZ11",
            "site_id": site, "nameplate_photo_key": prefix + uuid7(),
        ]
        let plate = change(job, "/assets", body)
        let link = change(job, "/jobs/" + job, ["asset_id": asset], method: "PATCH", version: 1)
            .adding(["unit_preview": body.adding(["site_name": "Sample lab"])])
        try field.enqueueWithCapture(
            [
                change(job, "/jobs", ["id": job, "reported_fault": "Load test"]),
                change(job, "/sites", ["id": site, "name": "Sample lab", "address": "30 Test Rd"]),
                plate, link,
            ], row: plate.id, bytes: photo, kind: "photo")
        try await field.sync()
        XCTAssertEqual(field.queue.map(\.id), [plate.id, link.id])
        XCTAssertEqual(field.queue.first?.int("status"), 404)
        XCTAssertEqual(field.syncSelection(link.id), plate.id)
        let unit = try XCTUnwrap(field.queueReview(job))
        XCTAssertEqual(unit.retryID, plate.id)
        try await field.retryCapture(unit)
        try await field.sync()
        XCTAssertTrue(field.queue.isEmpty, field.queue.first?.str("error") ?? "Missing unit response")
        let assignment = try await field.get("/jobs/" + job)
        XCTAssertEqual(assignment.str("asset_id"), asset)
        XCTAssertEqual(assignment.int("version"), 2)
        let nameplate = try await field.image("/v1/assets/" + asset + "/nameplate")
        XCTAssertTrue(nameplate.starts(with: [0xff, 0xd8]))
    }
}
