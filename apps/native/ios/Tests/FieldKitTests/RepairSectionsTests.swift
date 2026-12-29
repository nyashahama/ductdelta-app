import XCTest

@testable import FieldKit

final class RepairSectionsTests: XCTestCase {
    func testSavedCodesAndRemovedRowsSummarizeTheActiveFieldsOnly() {
        let draft = [
            "codes": "E1, E1", "pendingCode": "e2", "parts": "2", "part0": "Old", "removePart0": "yes",
            "part1": "XB-28", "qty1": "2", "gas": "1", "type0": "R-32", "notes": "Private",
        ]
        let form = RepairSections()
        XCTAssertTrue(form.open(.codes, draft))
        XCTAssertFalse(form.open(.parts, draft))
        XCTAssertEqual(RepairSection.codes.summary(draft, []), "3 codes")
        XCTAssertEqual(RepairSection.parts.summary(draft, []), "2 × XB-28")
        XCTAssertEqual(RepairSection.gas.summary(draft, []), "R-32")
        XCTAssertEqual(RepairSection.parts.summary([:], [], suggested: true), "Suggestions available")
        XCTAssertEqual(RepairSection.codes.summary(["codes": String(repeating: "W", count: 40)], []), "1 code")
    }

    func testFailedSaveReopensOnlyRelevantSectionsEvenAfterManualCollapse() {
        let warnings = [
            ReportWarning(field: "qty2", message: "Missing"), ReportWarning(field: "desc2", message: "Long"),
            ReportWarning(field: "notes", message: "Check"),
        ]
        let draft = ["parts": "3"]
        let first = RepairSections().revealing(warnings)
        XCTAssertTrue(first.open(.parts, draft))
        XCTAssertFalse(first.open(.codes, draft))
        XCTAssertEqual(RepairSection.parts.summary(draft, warnings), "Check 2 fields")
        let hidden = first.toggle(.parts, draft)
        XCTAssertFalse(hidden.open(.parts, draft))
        XCTAssertTrue(hidden.revealing(warnings).open(.parts, draft))
        XCTAssertTrue(first.revealing([]).open(.parts, draft))
        for name in ["charged0", "recovered3", "type5", "gas"] {
            XCTAssertEqual(RepairSection.field(name), .gas)
        }
        XCTAssertEqual(RepairSection.field("pendingCode"), .codes)
        XCTAssertNil(RepairSection.field("removeGas4"))
        XCTAssertNil(RepairSection.field("partNumber"))
    }
}
