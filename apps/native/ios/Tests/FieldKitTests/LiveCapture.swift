import XCTest

@testable import FieldKit

extension LiveTests {
    // The disposable server has no object for this syntactically valid key.
    // Its response should be identical to one following an upload sweep.
    @MainActor func expiredPhotos(_ field: Workspace, _ visit: String, _ photo: Data) async throws {
        let prefix = "t/" + field.profile.obj("tenant").id + "/uploads/"
        let shot = event(visit, "photo", ["caption": "Control enclosure", "key": prefix + uuid7()])
        try field.enqueueWithCapture([shot], row: shot.id, bytes: photo, kind: "photo")
        try await field.syncFieldChanges()
        let refused = try XCTUnwrap(field.queue.first)
        XCTAssertEqual(refused.int("status"), 404)
        XCTAssertTrue(captureKey(refused).isEmpty)
        XCTAssertEqual(try field.capture(refused), photo)
        let review = try XCTUnwrap(field.queueReview(visit))
        XCTAssertEqual(review.retryID, shot.id)
        try await field.syncFieldChanges()
        XCTAssertEqual(field.queueReview(visit), review)
        try await field.retryCapture(review)
        try await field.syncFieldChanges()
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
        try await field.syncFieldChanges()
        XCTAssertEqual(field.queue.map(\.id), [plate.id, link.id])
        XCTAssertEqual(field.queue.first?.int("status"), 404)
        XCTAssertEqual(field.syncSelection(link.id), plate.id)
        let unit = try XCTUnwrap(field.queueReview(job))
        XCTAssertEqual(unit.retryID, plate.id)
        try await field.retryCapture(unit)
        try await field.syncFieldChanges()
        XCTAssertTrue(field.queue.isEmpty, field.queue.first?.str("error") ?? "Missing unit response")
        let assignment = try await field.get("/jobs/" + job)
        XCTAssertEqual(assignment.str("asset_id"), asset)
        XCTAssertEqual(assignment.int("version"), 2)
        let nameplate = try await field.image("/v1/assets/" + asset + "/nameplate")
        XCTAssertTrue(nameplate.starts(with: [0xff, 0xd8]))
        try await duplicateEquipment(field, asset, photo)
    }

    // A second phone recorded the same serial at a different site offline.
    // Link only after a fresh check. The held report must not reach the API.
    @MainActor private func duplicateEquipment(_ field: Workspace, _ original: String, _ photo: Data) async throws {
        let job = uuid7()
        let site = uuid7()
        let unit = uuid7()
        let entered: Record = [
            "id": unit, "manufacturer_text": "SYNTHETIC", "model_text": "Q3", "serial": "ZZ11", "site_id": site,
        ]
        let plate = change(job, "/assets", entered)
        let link = change(job, "/jobs/" + job, ["asset_id": unit], method: "PATCH", version: 1)
            .adding(["unit_preview": entered.adding(["site_name": "West lab", "site_address": "140 Test Rd"])])
        let fix: Record = [
            "id": uuid7(), "accepted_brain_conclusion": false, "symptom": "Rattle", "root_cause": "Loose control",
            "action": "Tightened control", "fault_codes": ["E9"], "parts_used": [Record](),
            "refrigerant": [Record](), "service_result": "restored",
            "notes": "Verification: Ran cycle\nOffice note",
        ]
        let close = change(
            job, "/jobs/" + job + "/close", ["expected_asset_id": unit, "expected_fix_count": 0, "fix_record": fix])
        let group = [
            change(job, "/jobs", ["id": job, "reported_fault": "Rattle"]),
            change(job, "/sites", ["id": site, "name": "West lab", "address": "140 Test Rd"]), plate, link, close,
        ]
        try field.enqueueWithCapture(group, row: plate.id, bytes: photo, kind: "photo")
        try await field.syncFieldChanges()
        XCTAssertEqual(field.queue.map(\.id), [plate.id, link.id, close.id])
        XCTAssertEqual(field.queue.first?.int("status"), 409)
        XCTAssertEqual(field.queue.first?.obj("existing_unit").id, original)
        let review = try XCTUnwrap(field.unitReplacement(job))
        XCTAssertTrue(review.siteChanged && review.modelChanged)
        XCTAssertEqual(try field.reviewPlate(review.approval), photo)
        let patch = try await field.replaceUnit(review.approval)
        XCTAssertEqual(field.queue.map(\.id), [patch.id])
        XCTAssertNil(try field.reviewPlate(review.approval))
        try await field.syncFieldChanges()
        XCTAssertTrue(field.queue.isEmpty)
        let linked = try await field.get("/jobs/" + job)
        XCTAssertEqual(linked.str("asset_id"), original)
        XCTAssertEqual(linked.int("version"), 2)
        XCTAssertTrue(linked.str("fix_record_id").isEmpty)
        let draft = field.drafts.obj(review.target.draft)
        XCTAssertEqual(draft.str("action"), "Tightened control")
        XCTAssertEqual(draft.str("notes"), "Office note")
        XCTAssertEqual(draft.str("codes"), "E9")
    }
}
