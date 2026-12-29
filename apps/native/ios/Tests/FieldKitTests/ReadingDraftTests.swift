import XCTest

@testable import FieldKit

final class ReadingDraftTests: XCTestCase {
    private let key = Route(.reading, "v", "j", 2).draft
    private let fields: Record = ["reading": "20.", "unit": "degC"]

    func testOnlyChangesToDigitsOrUnitRefreshTheTimeForThisKey() throws {
        let first = Date(timeIntervalSince1970: 0.125)
        let later = Date(timeIntervalSince1970: 1)
        let saved = try XCTUnwrap(draftForSave(key, fields, [:], now: first))
        XCTAssertEqual(saved.str("_saved_at"), "1970-01-01T00:00:00.125Z")
        XCTAssertNil(fields["_saved_at"])
        let drafts: Record = [key: saved]
        for same in [fields, saved.adding(["_saved_at": "stale", "reading": " 20. "])] {
            XCTAssertEqual(draftForSave(key, same, drafts, now: later)?.str("_saved_at"), saved.str("_saved_at"))
        }
        for edit in [saved.adding(["reading": "20.0"]), saved.adding(["unit": "degF"])] {
            XCTAssertEqual(
                draftForSave(key, edit, drafts, now: later)?.str("_saved_at"), "1970-01-01T00:00:01.000Z")
        }
        let other = Route(.reading, "v", "j", 3).draft
        XCTAssertEqual(draftForSave(other, saved, drafts, now: later)?.str("_saved_at"), "1970-01-01T00:00:01.000Z")
        XCTAssertEqual(drafts.obj(key).str("_saved_at"), "1970-01-01T00:00:00.125Z")
    }

    func testOnlyExactReadingKeysGetMetadataOrClearOnBlankDigits() {
        let form = ["reading": "20.", "_evidence": "prior"]
        for name in [
            Route(.repair, "j", "a", 2).draft, Route(.visit, "v", "j").draft,
            "earlier:" + key, key + "|extra", Route(.reading, "v", "j", 0).draft,
        ] {
            XCTAssertEqual(draftForSave(name, form, [:]) as? [String: String], form)
        }
        XCTAssertNil(draftForSave(key, nil, [:]))
        XCTAssertNil(draftForSave(key, ["_saved_at": "stale"], [:]))
        XCTAssertNil(draftForSave(key, ["reading": "\n", "unit": "degC"], [:]))
        XCTAssertEqual(draftForSave(key, ["reading": "-"], [:])?.str("reading"), "-")
    }

    @MainActor func testSaveTimeStaysLocalToThisAccountAndCheckAcrossRestart() async throws {
        let service = ServiceStub()
        let work = try service.restore()
        let other = Route(.reading, "v", "j", 4).draft
        try work.saveDraft(key, fields: fields)
        let saved = work.drafts.obj(key).str("_saved_at")
        XCTAssertNotNil(timestamp(saved))
        try work.saveDraft(other, fields: fields)
        let again = try service.restore()
        XCTAssertEqual(again.drafts.obj(key).str("_saved_at"), saved)
        try again.saveDraft(key, fields: again.drafts.obj(key).adding(["reading": " "]))
        XCTAssertNil(again.drafts[key])
        XCTAssertEqual(again.drafts.obj(other).str("reading"), "20.")
        XCTAssertTrue(again.queue.isEmpty)
        XCTAssertTrue(try service.restore("other").drafts.isEmpty)
    }
}
