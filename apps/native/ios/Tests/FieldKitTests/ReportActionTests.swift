import XCTest

@testable import FieldKit

final class ReportActionTests: XCTestCase {
    func testFinalReviewKeepsWarningsFirstAndPrivateDetailsOut() {
        let fields = [
            "root_cause": "Loose\nconnector", "action": String(repeating: "🔧", count: 120),
            "notes": "internal", "result": "unverified", "restored": "stale", "unverified": "No access",
        ]
        let summary = repairReview(fields, "Safety warning")
        XCTAssertTrue(summary.hasPrefix("Safety warning\n\n"))
        XCTAssertTrue(summary.contains("Loose connector"))
        XCTAssertTrue(summary.contains("…"))
        XCTAssertTrue(summary.contains(ReportStrings.unverified))
        XCTAssertTrue(summary.contains("No access"))
        XCTAssertFalse(summary.contains("internal"))
        XCTAssertFalse(summary.contains("stale"))
        XCTAssertEqual(repairReview([:], "Check"), "Check")
        XCTAssertTrue(repairReview(["result": "restored"], "Check").contains(ReportStrings.restored))
    }

    let data: Record = ["id": "job", "asset_id": "unit", "version": 6]
    let edit = Route(.edit, "job", "unit", 6)
    let repair = Route(.repair, "job", "unit", 6)

    func testHideForChangedOrUnavailableReport() {
        for route in [
            Route(.report, "job", "unit", 6), Route(.edit, "old", "unit", 6), Route(.edit, "job", "other", 6),
            Route(.edit, "job", "unit", 5), Route(.repair, "job", "", 6), Route(.day),
        ] {
            XCTAssertEqual(reportAction(route, data, ready: true, issue: "", changed: true, wait: 0), .hidden)
        }
        XCTAssertEqual(reportAction(repair, data, ready: false, issue: "", changed: false, wait: 0), .hidden)
        XCTAssertEqual(
            reportAction(edit, data, ready: true, issue: "Newer report", changed: true, wait: 0), .hidden)
    }

    func testKeepOnePrimaryActionWhileTypingAndDuringCooldown() {
        XCTAssertEqual(reportAction(repair, data, ready: true, issue: "", changed: false, wait: 0), .close)
        XCTAssertEqual(reportAction(edit, data, ready: false, issue: "", changed: false, wait: 0), .done)
        XCTAssertEqual(reportAction(edit, data, ready: false, issue: "", changed: true, wait: 2), .waiting)
        XCTAssertEqual(reportAction(edit, data, ready: false, issue: "", changed: true, wait: 0), .save)
    }

    @MainActor func testClearingTheLastManualEntryKeepsNoEmptyDraft() async throws {
        let api = ServiceStub()
        let work = try api.restore()
        let job = data.adding(["assigned_to": "tech", "asset": ["id": "unit"], "status": "open"])
        api.request = { _, _ in job }
        let model = FieldModel(workspace: work, specs: [:])
        model.signedIn = true
        try await model.open(repair)
        model.set("symptom", "Fan stopped")
        XCTAssertTrue(model.flush())
        XCTAssertEqual(work.drafts.obj(repair.draft).str("symptom"), "Fan stopped")
        model.set("symptom", "")
        XCTAssertTrue(model.flush())
        XCTAssertNil(work.drafts[repair.draft])
        XCTAssertTrue(work.queue.isEmpty)
    }

    func testKeepTheFullConfirmationEvenWhenTheFooterMustFitBesideTheKeyboard() {
        let live = RepairPrompt(data, offline: false, saved: false, saving: false, failed: false)
        let offline = RepairPrompt(data, offline: true, saved: false, saving: false, failed: false)
        XCTAssertFalse(compactReport(false, 220, 220, 28))
        XCTAssertFalse(compactReport(true, 340, 460, 17))
        XCTAssertTrue(compactReport(true, 200, 480, 25))
        XCTAssertTrue(compactReport(true, 360, 275, 17))
        XCTAssertEqual(live.shortLabel, "Close job")
        XCTAssertEqual(offline.shortLabel, "Save offline")
        XCTAssertEqual(offline.label, "Save report offline")
        XCTAssertEqual(editorLines(3, 0, 22, 0), 8)
        XCTAssertEqual(editorLines(1, 400, 22, 0), 1)
        XCTAssertEqual(editorLines(3, 155, 24, 0), 4)
        XCTAssertEqual(editorLines(3, 155, 24, 60), 1)
    }

    func testWrappedCustomerLabelSharesTheKeyboardViewportWithTheWorkField() {
        // On iPhone SE at AX5 the short label itself takes two lines.
        // Two rows placed the border 18 pt under the divider above Save.
        let line = 47.5 * 1.3
        let label = 109.5
        XCTAssertEqual(editorLines(3, 233, line, 0, labelHeight: label), 1)
        XCTAssertEqual(editorLines(3, 233, line, 0, labelHeight: 54.5), 2)
        XCTAssertEqual(editorLines(3, 344, line, 0, labelHeight: label), 3)
        XCTAssertEqual(editorLines(3, 344, line, 55, labelHeight: label), 2)
        XCTAssertEqual(editorLines(3, 0, line, 0, labelHeight: label), 8)
    }

    func testVisitNoteOutlineCanBeHiddenEvenWithAVisibleCaret() throws {
        // iPhone SE at XXXL. The field ended at 391 pt with another
        // 14 pt of padding. Done started at 359 pt, above suggestions.
        let label = 288.0
        let toolbar = 359.0
        let height = 391 + 14 - label
        let clipped = try XCTUnwrap(
            EditorScroll.Adjustment("note", top: label, height: height, viewport: toolbar))
        var scroll = EditorScroll()
        scroll.measure(clipped, for: "note", focus: "note")
        XCTAssertEqual(scroll.adjustment(for: "note"), clipped)
        scroll.movedByHand = true
        XCTAssertNil(scroll.adjustment(for: "note"))
        let centered = (toolbar - height) / 2
        XCTAssertNil(EditorScroll.Adjustment("note", top: centered, height: height, viewport: toolbar))
    }

    func testReportCorrectionVisibilityIncludesTheWholeGroup() {
        // The SE keyboard can leave the caret visible with the warning
        // underneath the action. Values are points in the scrolling form.
        XCTAssertTrue(clippedEditor(top: 188.2, height: 123.2, viewport: 260.5))
        XCTAssertTrue(clippedEditor(top: -5, height: 123.2, viewport: 260.5))
        XCTAssertFalse(clippedEditor(top: 68.5, height: 123.2, viewport: 260.5))
        XCTAssertFalse(clippedEditor(top: 0, height: 260.5, viewport: 260.5))
        // A second centering cannot fit an oversized group or a pending layout.
        XCTAssertFalse(clippedEditor(top: -15, height: 292, viewport: 260.5))
        XCTAssertFalse(clippedEditor(top: 188, height: 123, viewport: 0))
    }

    func testLeaveSpaceBetweenAnInlineCorrectionAndTheFixedReportAction() {
        // On iPhone SE, the keyboard brought the caret into view and the
        // final warning baseline sat directly on the footer divider.
        let top = 214.7 - 74
        let height = 318.4 + 19.5 - 214.7
        XCTAssertTrue(clippedEditor(top: top, height: height, viewport: 260.5))
        XCTAssertTrue(clippedEditor(top: 134, height: height, viewport: 260.5))
        XCTAssertFalse(clippedEditor(top: 129, height: height, viewport: 260.5))
        // Accept a group that only just fits, even at the largest text size.
        XCTAssertFalse(clippedEditor(top: 0, height: 258, viewport: 260.5))
        XCTAssertTrue(clippedEditor(top: 3, height: 258, viewport: 260.5))
    }

    func testAKeyboardAdjustmentAfterTheFocusScrollCanRevealTheSameCorrectionAgain() {
        let field = "root_cause"
        var scroll = EditorScroll()
        func sample(_ top: Double) -> EditorScroll.Adjustment? {
            EditorScroll.Adjustment(field, top: top, height: 123.2, viewport: 260.5)
        }
        scroll.measure(sample(68.5), for: field, focus: field)
        XCTAssertNil(scroll.adjustment(for: field))
        scroll.measure(sample(140.7), for: field, focus: field)
        let request = scroll.adjustment(for: field)
        XCTAssertEqual(request?.field, field)
        scroll.measure(sample(140.6), for: field, focus: field)
        XCTAssertEqual(scroll.adjustment(for: field), request)
        scroll.measure(sample(188.2), for: field, focus: field)
        XCTAssertNotEqual(scroll.adjustment(for: field), request)
        scroll.measure(sample(68.5), for: field, focus: field)
        XCTAssertNil(scroll.adjustment(for: field))
        scroll.measure(sample(140.7), for: field, focus: field)
        XCTAssertEqual(scroll.adjustment(for: field), request)
    }

    func testUnchangedClippedCorrectionCanRetryUntilItFitsOrTheTechnicianScrolls() throws {
        let field = "root_cause"
        // The compact phone left the label at y=235 and the divider at
        // y=285. The caret fit, but the validation message was below it.
        let clipped = try XCTUnwrap(EditorScroll.Adjustment(field, top: 171, height: 124, viewport: 221))
        var scroll = EditorScroll()
        scroll.measure(clipped, for: field, focus: field)
        let delays = EditorScroll.settleDelays
        XCTAssertGreaterThan(delays.count, 1)
        XCTAssertLessThanOrEqual(delays.reduce(Duration.zero, +), .seconds(1))
        for _ in delays {
            XCTAssertEqual(scroll.adjustment(for: field), clipped)
            scroll.measure(clipped, for: field, focus: field)
        }
        scroll.measure(.init(field, top: 48, height: 124, viewport: 221), for: field, focus: field)
        XCTAssertNil(scroll.adjustment(for: field))
        scroll.measure(clipped, for: field, focus: field)
        scroll.movedByHand = true
        XCTAssertNil(scroll.adjustment(for: field))
    }

    func testReportCorrectionNeverOverridesAnIntentionalScrollOrAnotherField() {
        let field = "pendingCode"
        var scroll = EditorScroll()
        scroll.movedByHand = true
        scroll.measure(.init(field, top: -12, height: 88, viewport: 195), for: field, focus: field)
        XCTAssertNil(scroll.adjustment(for: field))
        scroll.movedByHand = false
        XCTAssertNil(scroll.adjustment(for: field))
        scroll.measure(.init(field, top: -12, height: 88, viewport: 195), for: field, focus: field)
        XCTAssertNil(scroll.adjustment(for: nil))
        XCTAssertNil(scroll.adjustment(for: "root_cause"))
        scroll.measure(.init("root_cause", top: 165, height: 126, viewport: 195), for: "root_cause", focus: field)
        scroll.measure(nil, for: "root_cause", focus: field)
        XCTAssertEqual(scroll.adjustment(for: field)?.field, field)
        scroll.measure(.init(field, top: -12, height: 224, viewport: 195), for: field, focus: field)
        XCTAssertNil(scroll.adjustment(for: field))
    }

    func testReportActionsDistinguishDraftFromQueuedClose() {
        let saving = RepairPrompt(data, offline: true, saved: false, saving: true, failed: false)
        XCTAssertEqual(saving.status, "Saving draft…")
        XCTAssertEqual(saving.label, "Save report offline")
        XCTAssertTrue(saving.canKeepOpen)
        let saved = RepairPrompt(data, offline: true, saved: true, saving: false, failed: false)
        XCTAssertTrue(saved.status.contains("Nothing sent"))
        XCTAssertTrue(saved.confirmation.contains("server confirms"))
        let live = RepairPrompt(
            data.adding(["session": ["status": "active"]]), offline: false, saved: true, saving: true, failed: true)
        XCTAssertFalse(live.canKeepOpen)
        XCTAssertEqual(live.status, "Draft not saved")
        XCTAssertEqual(live.label, "Confirm and close")
        XCTAssertTrue(emptyRepair(["_fixCount": "0", "_evidence": "visit", "symptom": "   "]))
        XCTAssertFalse(emptyRepair(["_original": "saved reference"]))
        XCTAssertFalse(emptyRepair(["qty0": "1."]))
    }

    func testWarnOnlyForTheCurrentVisitsSafetyDraft() {
        let key = Route(.visit, "visit", "job").draft
        let entry = ["feedback-2": "unsafe_suggestion", "why-2": "Inspect PANEL_A"]
        func review(_ drafts: Record, offline: Bool = false, status: String = "active") -> RepairPrompt {
            let job = data.adding(["session": ["id": "visit", "status": status]])
            return RepairPrompt(job, offline: offline, saved: true, saving: false, failed: false, drafts: drafts)
        }
        let live = review([:]).confirmation
        for offline in [false, true] {
            for status in ["active", "concluded"] {
                let prompt = review([key: entry], offline: offline, status: status)
                XCTAssertTrue(prompt.confirmation.contains("Your safety concern won’t be sent."))
                XCTAssertTrue(prompt.confirmation.contains("discard"))
                XCTAssertFalse(prompt.confirmation.contains("PANEL_A"))
                XCTAssertFalse(prompt.confirmation.contains("unsafe_suggestion"))
            }
        }
        XCTAssertEqual(review([key: entry], status: "ended").confirmation, live)
        XCTAssertEqual(review([Route(.visit, "other", "job").draft: entry]).confirmation, live)
        XCTAssertEqual(review([Route(.visit, "visit", "other").draft: entry]).confirmation, live)
        XCTAssertEqual(review([key: ["note": "unsafe_suggestion"]]).confirmation, live)
        XCTAssertEqual(review([key: ["feedback-2": "other"]]).confirmation, live)
    }
}
