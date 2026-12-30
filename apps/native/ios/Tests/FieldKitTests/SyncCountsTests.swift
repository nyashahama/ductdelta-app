import XCTest

@testable import FieldKit

final class SyncCountsTests: XCTestCase {
    func testAnEmptyQueueIsNotAReceiptForAnUnfinishedDraft() {
        XCTAssertEqual(SyncCounts([], 1).status(false), "No changes waiting")
        XCTAssertEqual(SyncCounts([], 0).status(false), "No changes waiting")
        let draft = SyncCounts([], 1, hasSent: true)
        XCTAssertFalse(draft.allSent)
        XCTAssertEqual(draft.draftDetail, "1 draft · Only on this phone")
        XCTAssertEqual(draft.heading(offline: true, waitingOnSpeech: false), "No changes waiting")
        XCTAssertEqual(draft.status(false), "No changes waiting")
    }

    func testOnlyConfirmAnOnlineSendAfterCheckingEarlierWork() {
        let sent = SyncCounts([], 0, hasSent: true)
        XCTAssertTrue(sent.allSent)
        XCTAssertEqual(sent.heading(offline: false, waitingOnSpeech: false), "All changes sent")
        XCTAssertEqual(sent.heading(offline: true, waitingOnSpeech: false), "No changes waiting")
        let unknown = SyncCounts([], 0, hasSent: true, earlierClear: false)
        XCTAssertNil(unknown.heading(offline: false, waitingOnSpeech: false))
        XCTAssertEqual(unknown.status(false), "Check earlier work")
        let pending = SyncCounts([["speech_after": 2]], 2, hasSent: true)
        XCTAssertEqual(pending.heading(offline: false, waitingOnSpeech: true), "Saved recordings")
        XCTAssertEqual(pending.heading(offline: false, waitingOnSpeech: false), "1 waiting")
        XCTAssertEqual(pending.draftDetail, "2 drafts · Only on this phone")
    }

    func testSignOutExplainsWhatWillBeLostAndWhichReviewWillHelp() {
        XCTAssertNil(SyncCounts([], 0).signOutWarning)
        XCTAssertEqual(
            SyncCounts([], 1).signOutWarning,
            "Signing out removes your drafts from this phone. Finish them first. Drafts don’t sync automatically.")
        XCTAssertEqual(
            SyncCounts([["error": "Denied"]], 0).signOutWarning,
            "Signing out removes unsent changes from this phone. Check sync first.")
        XCTAssertEqual(
            SyncCounts([["id": "one"]], 1).signOutWarning,
            "Signing out removes unsent changes and drafts from this phone. Sync changes and finish your drafts first."
        )
    }

    func testWaitingAndRefusedAreDisjointAndDraftsAreSeparate() {
        let rows: [Record] = [
            ["id": "one", "error": "Denied"], ["id": "two"], ["id": "three", "speech_after": 2],
        ]
        let counts = SyncCounts(rows, 1)
        XCTAssertEqual(counts.heading(offline: true, waitingOnSpeech: false), "1 needs attention")
        XCTAssertEqual(counts.waiting, 2)
        XCTAssertEqual(counts.attention, 1)
        XCTAssertEqual(counts.drafts, 1)
        XCTAssertEqual(counts.status(false), "1 needs attention · 2 waiting")
        XCTAssertEqual(counts.status(true), "Offline · 1 needs attention · 2 waiting")
        XCTAssertEqual(SyncCounts([], 0).status(true), "Offline · Viewing saved work")
        XCTAssertEqual(SyncCounts([["error": "Denied"]], 0).waiting, 0)
    }
}
