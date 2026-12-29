import XCTest

@testable import FieldKit

final class TranscriptReviewTests: XCTestCase {
    private func review(_ typed: String?, _ words: String, reported: String = "Not cooling", key: String = "clip")
        -> TranscriptReview
    {
        var fields = [
            "transcript": words, "pendingAudio": key, "_issueAudio": "staged", "issuePhoto0": "photo",
        ]
        fields["symptom"] = typed
        return TranscriptReview(reported, fields)
    }

    func testReplacementProtectsTypedWordsEvenWithoutAReportedIssue() {
        for report in ["Not cooling", ""] {
            let draft = review("Fan turns slowly", "  Motor stops.  ", reported: report)
            XCTAssertTrue(draft.replacePrompt?.contains("Motor stops.") == true)
            XCTAssertNil(draft.approve(append: false))
            let accepted = draft.approve(append: false, confirmed: true)
            XCTAssertEqual(accepted?["symptom"], "Motor stops.")
            XCTAssertEqual(accepted?["issueAudio"], "clip")
            XCTAssertEqual(accepted?["_issueAudio"], "staged")
            XCTAssertEqual(accepted?["issuePhoto0"], "photo")
            XCTAssertNil(accepted?["pendingAudio"])
            XCTAssertNil(accepted?["transcript"])
            XCTAssertEqual(draft.approve(append: true)?["symptom"], "Fan turns slowly\nMotor stops.")
        }
    }

    func testUnchangedAndEmptySymptomsNeedNoConfirmation() {
        for typed in [nil, "Not cooling", "  ", "Motor stops."] {
            let draft = review(typed, "Motor stops.")
            XCTAssertNil(draft.replacePrompt)
            XCTAssertEqual(draft.approve(append: false)?["symptom"], "Motor stops.")
        }
        XCTAssertFalse(review("", "Motor stops.").offersAppend)
        XCTAssertFalse(review("Motor stops.", "Motor stops.").offersAppend)
        XCTAssertEqual(review(nil, "Motor stops.").approve(append: true)?["symptom"], "Not cooling\nMotor stops.")
    }

    func testBlankWordsAndMissingUploadsCannotBeApproved() {
        for invalid in [review("Typed", "  \n  "), review("Typed", "More", key: "")] {
            XCTAssertFalse(invalid.canUse)
            XCTAssertFalse(invalid.canAppend)
            XCTAssertNil(invalid.approve(append: false, confirmed: true))
            XCTAssertNil(invalid.approve(append: true))
        }
    }

    func testSymptomLimitCountsTheLineBreakAndWholeUnicodeScalars() {
        let characters = String(repeating: "🧊", count: 3998)
        let fits = review("A", characters)
        XCTAssertTrue(fits.canAppend)
        XCTAssertNil(fits.warning)
        let full = review("AB", characters)
        XCTAssertTrue(full.canUse)
        XCTAssertFalse(full.canAppend)
        XCTAssertNotNil(full.warning)
        XCTAssertNil(full.approve(append: true))
        let long = review("Typed", characters + "123")
        XCTAssertFalse(long.canUse)
        XCTAssertNotNil(long.warning)
        XCTAssertNil(long.approve(append: false, confirmed: true))
    }
}
