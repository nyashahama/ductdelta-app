import XCTest

@testable import FieldKit

final class ReadingRecoveryTests: XCTestCase {
    private let key = Route(.reading, "v", "job", 2).draft
    private let visit = Route(.visit, "v", "job")
    private let digits: Record = ["reading": "20.00", "unit": "degC"]
    private let reading = event(
        "v", "reading",
        [
            "for_card_seq": 2, "quantity": ["value": 20, "unit": "degC"] as Record,
            "confirmed_out_of_range": false,
        ])
    private let skip = event("v", "skip", ["for_card_seq": 2, "reason": "no_access"])
    private let summary: Record = ["id": "v", "job_id": "job", "status": "active"]

    private func receipt(_ row: Record, job: String = "job", payload: Record = [:]) -> Record {
        let body = row.obj("body")
        let saved = body.adding([
            "seq": 3, "actor": "tech", "actor_user_id": "tech", "payload": body.obj("payload").adding(payload),
        ])
        return [
            "id": row.id, "status": 201,
            "body": ["session": summary.adding(["job_id": job]), "event": saved] as Record,
        ]
    }

    @MainActor func testRefusalCountsOnceAcrossRestartAndDiscardRestoresExactEntry() async throws {
        for row in [reading, skip] {
            let api = ServiceStub()
            let work = try api.restore()
            try work.saveDraft(key, fields: digits)
            let original = work.drafts[key] as? [String: String]
            try work.enqueue([row], draft: row.id == reading.id ? key : visit.draft)
            let pending = try api.restore()
            XCTAssertEqual(pending.counts.waiting, 1)
            XCTAssertEqual(pending.counts.drafts, 0)
            api.request = { _, body in
                XCTAssertEqual(
                    try JSONSerialization.data(withJSONObject: body?.rows("mutations") ?? [], options: .sortedKeys),
                    try JSONSerialization.data(withJSONObject: [row], options: .sortedKeys))
                return ["results": [["id": row.id, "status": 409] as Record]]
            }
            try await pending.sync()
            let refused = try api.restore()
            XCTAssertEqual(refused.counts.attention, 1)
            XCTAssertEqual(refused.counts.drafts, 0)
            XCTAssertTrue(try api.restore("other").queue.isEmpty)
            let owner = try api.restore()
            try owner.discard("v")
            XCTAssertEqual(try api.restore().drafts[key] as? [String: String], original)
        }
    }

    @MainActor func testSavingBeforeAutosaveRecoversTheFinalDigits() async throws {
        let api = ServiceStub()
        let work = try api.restore()
        let model = FieldModel(workspace: work, specs: [:])
        let rejection: Record = ["id": reading.id, "status": 409]
        api.request = { [self] path, _ in
            if path == "/sync" { return ["results": [rejection]] }
            if path == "/jobs/job" { return ["id": "job", "version": 1, "session": summary] }
            return summary
        }
        try await model.open(Route(.reading, "v", "job", 2))
        model.signedIn = true
        model.set("unit", "degC")
        model.set("reading", "20.00")
        try await model.save([reading], visit)
        XCTAssertEqual(model.route.page, .sync)
        try work.discard("v")
        XCTAssertEqual(work.drafts.obj(key).str("reading"), "20.00")
        XCTAssertNotNil(timestamp(work.drafts.obj(key).str("_saved_at")))
    }

    @MainActor func testReceiptRetiresOnlyTheSubmittedCopyLeavingNotesAndNewerEdits() async throws {
        let later = Route(.reading, "v", "job", 4).draft
        let other = Route(.reading, "other", "job", 2).draft
        let otherJob = Route(.reading, "v", "another", 2).draft
        for row in [reading, skip] {
            for edit in [false, true] {
                let api = ServiceStub()
                let work = try api.restore()
                let success = receipt(row)
                for draft in [key, later, other, otherJob] { try work.saveDraft(draft, fields: digits) }
                try work.saveDraft(visit.draft, fields: ["note": "Keep"])
                let skipping = row.id == skip.id
                try work.enqueue(
                    [row], draft: skipping ? visit.draft : key, retaining: skipping ? ["note": "Keep"] : nil)
                if edit { try work.saveDraft(key, fields: ["reading": "25", "unit": "degC"]) }
                api.request = { _, _ in ["results": [success]] }
                try await work.sync()
                let again = try api.restore()
                XCTAssertTrue(again.queue.isEmpty)
                XCTAssertEqual(again.drafts.obj(key).str("reading"), edit ? "25" : "")
                XCTAssertEqual(again.drafts.obj(visit.draft).str("note"), "Keep")
                for draft in [later, other, otherJob] {
                    XCTAssertEqual(again.drafts.obj(draft).str("reading"), "20.00")
                }
            }
        }
    }

    @MainActor func testUnmatchedReceiptsKeepTheOriginalRequestAndRecovery() async throws {
        for result in [
            receipt(reading, job: "wrong"), receipt(reading, payload: ["for_card_seq": 4]),
            receipt(reading, payload: ["v": 2]),
            receipt(reading, payload: ["quantity": ["unit": "degC", "value": 30] as Record]),
        ] {
            let api = ServiceStub()
            let work = try api.restore()
            try work.saveDraft(key, fields: digits)
            try work.enqueue([reading], draft: key)
            api.request = { _, _ in ["results": [result]] }
            try await work.sync()
            XCTAssertEqual(work.queue.map(\.id), [reading.id])
            try work.discard("v")
            XCTAssertEqual(work.drafts.obj(key).str("reading"), "20.00")
        }
    }

    @MainActor func testDiscardCannotRestoreAnOlderEntryOverLaterWorkOnTheSameCheck() async throws {
        for mode in ["edited", "cleared", "queued", "confirmed"] {
            let api = ServiceStub()
            let work = try api.restore()
            let success = receipt(skip)
            try work.saveDraft(key, fields: digits)
            try work.enqueue([reading], draft: key)
            if mode == "edited" || mode == "cleared" {
                try work.saveDraft(key, fields: ["reading": "21", "unit": "degC"])
                if mode == "cleared" { try work.saveDraft(key, fields: nil) }
            } else {
                try work.enqueue([skip], draft: visit.draft)
            }
            if mode == "confirmed" {
                api.request = { _, _ in ["results": [success]] }
                try await work.sync()
                XCTAssertEqual(work.queue.map(\.id), [reading.id])
                api.request = { _, _ in throw ServiceError("Access revoked", status: 403) }
                _ = try? await work.get(visit.path)
                XCTAssertTrue(try work.cached(visit.path).isEmpty)
            }
            let again = try api.restore()
            try again.discard("v")
            XCTAssertEqual(again.drafts.obj(key).str("reading"), mode == "edited" ? "21" : "")
        }
    }

    @MainActor func testStaleMeterRouteCannotTakeAnotherCardsDraft() async throws {
        let work = try ServiceStub().restore()
        let later = Route(.reading, "v", "job", 4).draft
        try work.saveDraft(later, fields: digits)
        XCTAssertThrowsError(try work.enqueue([reading], draft: later))
        XCTAssertTrue(work.queue.isEmpty)
        XCTAssertEqual(work.drafts.obj(later).str("reading"), "20.00")
    }

    @MainActor func testOnlyAnExactServerCopyRetiresTheDraftAfterDiscard() async throws {
        for row in [reading, skip] {
            for mode in ["another phone", "lost reply", "wrong value", "wrong owner"] {
                let api = ServiceStub()
                let work = try api.restore()
                try work.saveDraft(key, fields: digits)
                let original = work.drafts[key] as? [String: String]
                try work.enqueue([row], draft: visit.draft)
                let result = receipt(row).obj("body")
                var saved = result.obj("event")
                switch mode {
                case "another phone": saved["id"] = uuid7()
                case "wrong owner": saved["actor_user_id"] = "other"
                case "wrong value":
                    let change: Record =
                        row.id == reading.id
                        ? ["quantity": ["value": 19, "unit": "degC"] as Record] : ["reason": "other"]
                    saved["payload"] = saved.obj("payload").adding(change)
                default: break
                }
                if mode == "lost reply" {
                    api.request = { _, _ in throw URLError(.notConnectedToInternet) }
                    do {
                        try await work.sync()
                        XCTFail("Expected a lost reply")
                    } catch {}
                } else {
                    api.request = { _, _ in ["results": [["id": row.id, "status": 409] as Record]] }
                    try await work.sync()
                }
                try work.store(visit.path, summary.adding(["events": [saved]]))
                let again = try api.restore()
                try again.discard("v")
                let final = try api.restore()
                XCTAssertTrue(final.queue.isEmpty)
                XCTAssertEqual(final.drafts[key] as? [String: String], mode == "lost reply" ? nil : original, mode)
                XCTAssertEqual(try final.cached(visit.path).rows("events").first?.id, saved.id, mode)
            }
        }
    }

    @MainActor func testDiscardExplainsWhereToFindTheUnsentReading() async throws {
        let work = try ServiceStub().restore()
        try work.saveDraft(key, fields: digits)
        try work.enqueue([reading], draft: key)
        let shown = try XCTUnwrap(work.queueReview("v"))
        XCTAssertTrue(shown.consequences.contains("Saved drafts"))
        try work.saveDraft(key, fields: nil)
        let after = try XCTUnwrap(work.queueReview("v"))
        XCTAssertFalse(after.consequences.contains("Saved drafts"))
        XCTAssertThrowsError(try work.discard(shown))
    }
}
