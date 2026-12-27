import XCTest

@testable import FieldKit

final class IssueEntryTests: XCTestCase {
    let reported = "Freezer temperature rising"

    func testUneditedIssueStartsWithTheReportedText() {
        let entry = IssueEntry("  " + reported + "\n", nil)
        XCTAssertEqual(entry.text, reported)
        XCTAssertEqual(entry.symptom, reported)
        XCTAssertFalse(entry.changed)
        XCTAssertFalse(entry.canRestore)
    }

    func testClearingTheTextDoesNotSilentlyReinstateTheReport() {
        for text in ["", "  \n"] {
            let entry = IssueEntry(reported, text)
            XCTAssertEqual(entry.text, text)
            XCTAssertEqual(entry.symptom, "")
            XCTAssertTrue(entry.changed)
            XCTAssertTrue(entry.canRestore)
            XCTAssertFalse(entry.needsConfirmation)
        }
    }

    func testOnlyDifferentNonemptyWordsNeedAConfirmation() {
        let draft = IssueEntry(reported, "  Fan stops twice \n")
        XCTAssertTrue(draft.needsConfirmation)
        XCTAssertEqual(draft.text, "  Fan stops twice \n")
        XCTAssertEqual(draft.symptom, "Fan stops twice")
        XCTAssertTrue(draft.canRestore)
        XCTAssertFalse(IssueEntry(reported, reported + " ").changed)
        XCTAssertFalse(IssueEntry(reported, reported).needsConfirmation)
        XCTAssertFalse(IssueEntry(" \n", "First observation").canRestore)
    }

    func testPreviewAbbreviatesOnlyThePrompt() {
        let long = String(repeating: "frost ", count: 320) + "on coil"
        let draft = IssueEntry(long, "Fan stopped")
        XCTAssertTrue(draft.prompt.contains("frost"))
        XCTAssertTrue(draft.prompt.hasSuffix("…"))
        XCTAssertEqual(draft.reported, long)
        XCTAssertEqual(draft.symptom, "Fan stopped")
    }
}
