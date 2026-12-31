import XCTest

@testable import FieldKit

final class UnitTransferTests: XCTestCase {
    @MainActor func testSaveRequiresFreshReviewAndKeepsFirstRepairAsDraftEvenWhenTheLinkFails() async throws {
        let api = ServiceStub()
        let s = UnitConflictTestsData()
        let work = try api.restore()
        try work.store("/jobs/" + s.job, s.order)
        let plate = s.refused.adding(["body": s.entered.adding(["nameplate_photo_key": "upload"])])
        let group = [plate, s.selection, s.report]
        let file = Data([1, 2, 3])
        try work.enqueueWithCapture(group, row: plate.id, bytes: file, kind: "photo")
        let check = try XCTUnwrap(work.unitReplacement(s.job))
        XCTAssertEqual(check.actionLabel, "Link unit and remove photo")
        XCTAssertTrue(check.confirmation.contains(UnitStrings.removeLocalPhoto))
        XCTAssertTrue(check.confirmation.contains(UnitStrings.keepReport))
        XCTAssertNil(try work.capture(plate))
        XCTAssertEqual(try work.reviewPlate(check.approval), file)
        api.request = { path, _ in
            path == "/jobs/" + s.job ? s.order : s.existing.adding(["site_address": "Changed"])
        }
        do {
            try await work.replaceUnit(check.approval)
            XCTFail("Changed address")
        } catch {}
        XCTAssertEqual(work.queue.map(\.id), group.map(\.id))
        XCTAssertEqual(try work.reviewPlate(check.approval), file)
        api.request = { path, _ in
            path == "/jobs/" + s.job ? s.order : s.existing
        }
        let saved = try await work.replaceUnit(check.approval)
        let copy = try api.restore()
        XCTAssertNil(try copy.reviewPlate(check.approval))
        XCTAssertFalse(api.storage.records.keys.contains { $0.hasSuffix("\nfiles\n" + plate.id) })
        XCTAssertEqual(copy.queue.count, 1)
        let selection = try XCTUnwrap(copy.queue.first)
        XCTAssertFalse(group.map(\.id).contains(selection.id))
        XCTAssertEqual(saved.id, selection.id)
        XCTAssertEqual(selection.str("idempotency_key"), selection.id)
        XCTAssertEqual(selection.str("if_match"), "\"2\"")
        XCTAssertEqual(selection.str("method"), "PATCH")
        XCTAssertEqual(selection.obj("body") as? [String: String], ["asset_id": s.existing.id])
        XCTAssertEqual(copy.drafts.obj(s.target.draft).str("codes"), "E9")
        XCTAssertEqual(copy.firstUnitRepairRoute(jobView(s.order, copy.queue)), s.target)
        api.request = { _, _ in ["results": [["id": selection.id, "status": 412]]] }
        try await copy.sync()
        let final = try api.restore()
        XCTAssertEqual(final.queue.first?.int("status"), 412)
        XCTAssertEqual(final.drafts.obj(s.target.draft).str("action"), "Tightened")
    }

    @MainActor func testRecheckStopsOnDraftWriteDuringNetworkRequest() async throws {
        let api = ServiceStub()
        let s = UnitConflictTestsData()
        let work = try api.restore()
        try work.store("/jobs/" + s.job, s.order)
        try work.enqueue([s.refused, s.selection])
        try work.saveDraft(s.source.draft, fields: s.fields)
        let review = try XCTUnwrap(work.unitReplacement(s.job))
        let edited = s.fields.merging(["pendingCode": "  fault  "]) { _, v in v }
        api.request = { path, _ in
            try work.saveDraft(s.source.draft, fields: edited)
            return path == "/jobs/" + s.job ? s.order : s.existing
        }
        do {
            try await work.replaceUnit(review.approval)
            XCTFail("Later edit")
        } catch {}
        XCTAssertEqual(work.queue.count, 2)
        let updated = try XCTUnwrap(work.unitReplacement(s.job))
        XCTAssertEqual(updated.fields, edited)
        api.request = { path, _ in path == "/jobs/" + s.job ? s.order : s.existing }
        try await work.replaceUnit(updated.approval)
        let copy = try api.restore()
        XCTAssertNil(copy.drafts[s.source.draft])
        XCTAssertEqual(copy.drafts[s.target.draft] as? [String: String], edited)
    }
}
