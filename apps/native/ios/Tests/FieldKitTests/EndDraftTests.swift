import XCTest

@testable import FieldKit

final class EndDraftTests: XCTestCase {
    let visit: Record = ["id": "visit", "job_id": "job", "status": "active"]
    let reading = Route(.reading, "visit", "job", 2).draft
    let newer = Route(.reading, "visit", "job", 3).draft
    let other = Route(.reading, "next", "job", 2).draft
    let current = Route(.repair, "job", "unit", 3).draft
    let manual = Route(.repair, "job", "unit", 2).draft
    let site = Route(.identify, "job", "", 1).draft
    @MainActor func testConfirmTheExactWorkAfterRestartAndKeepOtherVisits() async throws {
        for action in ["abandon", "close", "cancel"] {
            let api = ServiceStub()
            let work = try api.restore()
            let ending = action == "abandon"
            let cancel = action == "cancel"
            try work.store("/sessions/visit", visit)
            for key in [reading, newer, other] { try work.saveDraft(key, fields: ["reading": "3.", "unit": "V"]) }
            try work.saveDraft(current, fields: ["_evidence": "visit\nclear\n\n", "action": "Checked filter"])
            try work.saveDraft(manual, fields: ["_evidence": "\nclear\n\n", "notes": "Earlier manual report"])
            try work.saveDraft(
                site, fields: ["_jobSite": "job", "site": "Bakery", "mode": "new", "serial": "Keep me"])
            let row =
                cancel
                ? change("job", "/jobs/job/cancel", [:], version: 3)
                : change(
                    "visit", "/sessions/visit/" + action,
                    ending ? ["event_id": "end", "reason": "escalated"] : ["fix_record": ["id": "repair"]])
            let receipt: Record =
                cancel
                ? ["id": "job", "status": "cancelled", "version": 4]
                : ending
                    ? visit.adding(["status": "abandoned"])
                    : [
                        "id": "repair", "job_id": "job", "session_id": "visit", "asset_id": "unit", "version": 1,
                        "confirmed_by": "tech",
                        "root_cause": "Filter",
                    ]
            try work.enqueue([row])
            XCTAssertNotNil(work.drafts[reading])
            XCTAssertNotNil(work.drafts[current])
            let restarted = try api.restore()
            try restarted.saveDraft(newer, fields: ["reading": "3.7", "unit": "V"])
            api.request = { _, sent in
                XCTAssertEqual(Set(sent!.rows("mutations")[0].keys), Set(row.keys))
                return ["results": [["id": row.id, "body": receipt, "status": 200] as Record]]
            }
            try await restarted.sync()
            let saved = try api.restore()
            XCTAssertTrue(saved.queue.isEmpty)
            XCTAssertEqual(saved.drafts[reading] == nil, !cancel)
            XCTAssertEqual(saved.drafts[current] == nil, !cancel)
            XCTAssertEqual(saved.drafts[manual] == nil, !ending)
            XCTAssertEqual(saved.drafts.obj(newer).str("reading"), "3.7")
            XCTAssertEqual(saved.drafts.obj(other).str("reading"), "3.")
            XCTAssertEqual(saved.drafts.obj(site).str("site"), ending ? "Bakery" : "")
            XCTAssertEqual(saved.drafts.obj(site).str("serial"), "Keep me")
        }
    }

    @MainActor func testAfterExpiryRejectCrossJobReplyAndKeepDraftUntilConfirmed() async throws {
        let api = ServiceStub()
        let work = try api.restore()
        try work.store("/sessions/visit", visit)
        try work.saveDraft(manual, fields: ["notes": "On this job"])
        let row = change("visit", "/sessions/visit/close", ["fix_record": ["id": "fix"]])
        try work.enqueue([row], draft: current)
        api.request = { _, _ in throw ServiceError("Sign in", status: 401) }
        do {
            _ = try await work.get("/me")
            XCTFail()
        } catch {}
        XCTAssertFalse(work.signedIn)
        XCTAssertTrue(try api.restore("other").queue.isEmpty)
        let resumed = try api.restore()
        XCTAssertTrue(try resumed.cached("/sessions/visit").isEmpty)
        let staged = try XCTUnwrap(resumed.queue.first)
        let saved: Record = [
            "id": "fix", "job_id": "job", "session_id": "visit", "asset_id": "unit", "version": 1,
            "confirmed_by": "tech",
            "root_cause": "Filter",
        ]
        XCTAssertFalse(validReceipt(staged, saved.adding(["job_id": "other"])))
        XCTAssertFalse(validReceipt(staged, saved.adding(["asset_id": "other"])))
        XCTAssertTrue(validReceipt(staged, saved))
        XCTAssertTrue(confirmedDrafts(resumed.drafts, [staged], [["id": row.id, "status": 409]])[manual] != nil)
        api.request = { _, _ in ["results": [["id": row.id, "body": saved, "status": 201] as Record]] }
        try await resumed.sync()
        XCTAssertTrue(resumed.queue.isEmpty)
        XCTAssertNil(try api.restore().drafts[manual])
    }
}
