import XCTest

@testable import FieldKit

final class PhotoRetakeTests: XCTestCase {
    private let route = Route(.identify, "job", "", 1)
    private let job: Record = ["id": "job", "assigned_to": "tech", "status": "open", "version": 1]
    private let site = [
        "site": "Hall", "address": "1 Main", "siteId": "s", "selectedSite": "Hall",
        "siteVersion": "2", "_jobSite": "job", "mode": "new",
    ]

    @MainActor private func preview(_ work: Workspace, _ byte: UInt8) throws -> PhotoReview {
        let scope = PhotoScope(epoch: work.epoch, route: route, purpose: .nameplate)
        let review = PhotoReview().begin(scope)
        return review.complete(try XCTUnwrap(review.token), scope, Data([byte]))
    }

    @MainActor func testCompletedRetakeKeepsSiteAndDropsTheWholeOldReadEvenOffline() async throws {
        let work = try ServiceStub().restore()
        try work.store(route.path, job)
        let first = try work.commitPhoto(preview(work, 1), route, site).fields
        let file = try XCTUnwrap(first["_plate"])
        let edited = first.merging([
            "serial": "A corrected", "plate": "upload-A", "model": "A", "manufacturer": "Old",
            "refrigerant": "R-12", "voltage": "120", "modelId": "id-A", "matched": "Old|A", "mode": "existing",
        ]) { _, new in new }
        try work.saveDraft(route.draft, fields: edited)
        let next = try work.commitPhoto(preview(work, 2), route, edited).fields
        XCTAssertEqual(next.filter { $0.key != "_plate" }, site)
        XCTAssertEqual(work.drafts[route.draft] as? [String: String], next)
        XCTAssertNil(try work.stagedMedia(file))
        XCTAssertEqual(try work.stagedMedia(next["_plate"] ?? ""), Data([2]))
    }

    @MainActor func testFirstScanFillsGapsButRetakeAndRemovalCannotReuseTheSerialOrMatch() async throws {
        let api = ServiceStub()
        let work = try api.restore()
        api.put = { _, _ in }
        api.request = { path, body in
            if path == "/uploads" { return ["key": "upload"] }
            XCTAssertEqual(body?.str("site_id"), "s")
            return [
                "fields": [
                    "manufacturer": ["value": "Maker"], "model": ["value": "M"],
                    "serial": ["value": "B", "confidence": 0.7] as Record,
                ] as Record,
                "equipment_model": ["id": "m"],
                "existing_asset": ["id": "b", "manufacturer_text": "Maker", "serial": "B"],
            ]
        }
        try work.store(route.path, job)
        var typed = site
        typed["serial"] = "A"
        let first = try await work.scanPlate(route, typed, preview(work, 1)) { true }
        XCTAssertEqual(first.fields["serial"], "A")
        XCTAssertEqual(first.fields["modelId"], "m")
        XCTAssertNil(first.match)
        XCTAssertNil(plateWarning(first.fields, "serial"))
        let next = try await work.scanPlate(route, first.fields, preview(work, 2)) { true }
        XCTAssertEqual(next.fields["serial"], "B")
        XCTAssertEqual(next.match?.id, "b")
        XCTAssertNotNil(plateWarning(next.fields, "serial"))
        var edited = next.fields
        edited["serial"] = "B2"
        XCTAssertNil(plateWarning(edited, "serial"))
        let removed = try work.removePlate(route, edited)
        XCTAssertEqual(removed, site)
        XCTAssertEqual(work.drafts[route.draft] as? [String: String], site)
        XCTAssertNil(try work.stagedMedia(next.fields["_plate"] ?? ""))
        let after = try await work.scanPlate(route, removed, preview(work, 3)) { true }
        XCTAssertEqual(after.fields["serial"], "B")
    }

    @MainActor func testCancelledOrStaleReadLeavesDraftAndFileAloneAndRejectedKeyIsNotSaved() async throws {
        let api = ServiceStub()
        let work = try api.restore()
        try work.store(route.path, job)
        var original = try work.commitPhoto(preview(work, 1), route, site).fields
        original["serial"] = "A corrected"
        original["plate"] = "upload-A"
        try work.saveDraft(route.draft, fields: original)
        api.put = { _, _ in }
        for attempt in ["cancel", "stale", "rejected"] {
            var current = true
            api.request = { path, _ in
                if path == "/uploads" { return ["key": "upload-B"] }
                if attempt == "cancel" { throw CancellationError() }
                if attempt == "rejected" { throw ServiceError("Invalid photo", status: 422) }
                current = false
                return ["fields": ["serial": ["value": "B"]]]
            }
            do {
                let next = try await work.scanPlate(route, original, preview(work, 2)) { current }
                XCTAssertEqual(attempt, "rejected")
                XCTAssertNil(next.fields["plate"])
                XCTAssertNil(next.fields["serial"])
                XCTAssertEqual(try work.stagedMedia(next.fields["_plate"] ?? ""), Data([2]))
            } catch is CancellationError {
                XCTAssertNotEqual(attempt, "rejected")
                XCTAssertEqual(work.drafts[route.draft] as? [String: String], original)
                XCTAssertEqual(try work.stagedMedia(original["_plate"] ?? ""), Data([1]))
            }
        }
    }

    @MainActor func testStoppingRecognitionKeepsThePreviewUntilExplicitDiscard() async throws {
        let api = ServiceStub()
        let work = try api.restore()
        let model = FieldModel(workspace: work, specs: [:])
        api.request = { [self] path, _ in
            if path == route.path { return job }
            if path == "/uploads" { return ["key": "upload"] }
            throw CancellationError()
        }
        api.put = { _, _ in }
        try await model.open(route)
        model.fields = site
        model.photo = try preview(work, 3)
        do { try await model.readPlate(model.photo) } catch is CancellationError {}
        XCTAssertEqual(model.photo.preview, Data([3]))
        XCTAssertEqual(model.fields, site)
        XCTAssertTrue(model.transferProgress.isEmpty)
        XCTAssertNil(work.drafts[route.draft])
        model.discardPhoto()
        XCTAssertFalse(model.photo.pending)
    }

    @MainActor func testReadingAgainReusesTheUploadAndRespectsClearedFieldsAndAManualModel() async throws {
        let api = ServiceStub()
        let work = try api.restore()
        try work.store(route.path, job)
        var uploads = 0
        api.put = { _, _ in uploads += 1 }
        api.request = { path, _ in
            if path == "/uploads" { return ["key": "upload"] }
            return [
                "fields": ["manufacturer": ["value": "Maker"], "model": ["value": "M"], "serial": ["value": "B"]],
                "equipment_model": ["id": "catalog"],
            ]
        }
        var typed = site
        typed["serial"] = "A"
        typed["model"] = "m"
        let first = try await work.scanPlate(route, typed, preview(work, 1)) { true }
        XCTAssertEqual(first.fields["modelId"], "catalog")
        var edited = first.fields
        edited["serial"] = ""
        edited["modelId"] = "manual"
        let retry = try await work.scanPlate(route, edited, nil) { true }
        XCTAssertEqual(uploads, 1)
        XCTAssertEqual(retry.fields["serial"], "")
        XCTAssertEqual(retry.fields["modelId"], "manual")
        XCTAssertEqual(retry.fields["_plate"], first.fields["_plate"])
    }
}
