import XCTest

@testable import FieldKit

final class ReportCodesTests: XCTestCase {
    func testPromptFollowsOnlyAddedCodes() {
        let draft = ReportCodes(["pendingCode": "E1, E2"])
        XCTAssertEqual(draft.entryLabel, "Code on display")
        XCTAssertEqual(ReportCodes(draft.add()).entryLabel, "Next code")
        XCTAssertEqual(ReportCodes(["codes": ", , "]).entryLabel, "Code on display")
    }

    func testSaveIncludesLastInputAndMatchesAddEvenWithPastedCodes() {
        let draft = ["codes": " e1, , E2, ", "pendingCode": " e2, e3, E3, e4 ", "notes": "Keep"]
        let entry = ReportCodes(draft)
        XCTAssertEqual(entry.codes, ["E1", "E2"])
        XCTAssertEqual(entry.values, ["E1", "E2", "E3", "E4"])
        XCTAssertTrue(entry.canAdd)
        XCTAssertEqual(entry.add(), ["codes": "E1, E2, E3, E4", "pendingCode": ""])
        let added = ReportCodes(draft.merging(entry.add()) { _, new in new })
        XCTAssertEqual(added.codes, entry.values)
        XCTAssertFalse(added.canAdd)
        XCTAssertTrue(added.add().isEmpty)
        XCTAssertTrue(ReportCodes(["pendingCode": " ,  , "]).add().isEmpty)
        XCTAssertNotNil(ReportCodes(["pendingCode": "E\0A"]).warning)
    }

    func testRemoveOnlyTheSelectedDuplicateAndKeepTyping() {
        let draft = ["codes": "E7, E8, E7", "pendingCode": " e9 "]
        let entry = ReportCodes(draft)
        XCTAssertEqual(entry.remove(0), ["codes": "E8, E7"])
        XCTAssertEqual(entry.remove(2), ["codes": "E7, E8"])
        XCTAssertTrue(entry.remove(-1).isEmpty)
        XCTAssertTrue(entry.remove(3).isEmpty)
        let remaining = ReportCodes(draft.merging(entry.remove(2)) { _, new in new })
        XCTAssertEqual(remaining.values, ["E7", "E8", "E9"])
    }

    func testLimitCountsTheUppercaseCodePointsAndLeavesInvalidInputForCorrection() {
        let full = String(repeating: "🌡", count: 40)
        XCTAssertNil(ReportCodes(["pendingCode": full]).warning)
        XCTAssertNil(ReportCodes(["pendingCode": String(repeating: "E", count: 38) + "ß"]).warning)
        for draft in [
            ["codes": full + "x"], ["pendingCode": String(repeating: "E", count: 39) + "ß"],
            ["pendingCode": String(repeating: "e\u{301}", count: 21)],
        ] {
            let entry = ReportCodes(draft)
            XCTAssertTrue(entry.warning?.contains("40") == true)
            XCTAssertFalse(entry.canAdd)
            XCTAssertTrue(entry.add().isEmpty)
        }
    }

    func testExplainAnOverlongCodeAfterChangingCase() {
        let code = String(repeating: "r", count: 39) + "ß"
        let entry = ReportCodes(["pendingCode": code])
        XCTAssertTrue(entry.warning?.contains("uppercase") == true)
        XCTAssertEqual(entry.add(), [:])
        XCTAssertNil(ReportCodes(["pendingCode": String(code.dropFirst())]).warning)
    }

    func testCountLimitAppliesAfterDeduplicatingOnlyNewInput() {
        let full = (0..<20).map { "E\($0)" }.joined(separator: ", ")
        let duplicate = ReportCodes(["codes": full, "pendingCode": " e9 "])
        XCTAssertNil(duplicate.warning)
        XCTAssertEqual(duplicate.values.count, 20)
        XCTAssertEqual(duplicate.add()["pendingCode"], "")
        let draft = ["codes": full, "pendingCode": "e20"]
        let overflow = ReportCodes(draft)
        XCTAssertTrue(overflow.warning?.contains("20") == true)
        XCTAssertTrue(overflow.add().isEmpty)
        let corrected = ReportCodes(draft.merging(overflow.remove(0)) { _, new in new })
        XCTAssertNil(corrected.warning)
        XCTAssertEqual(corrected.values.last, "E20")
        XCTAssertEqual(corrected.values.count, 20)
    }
}
