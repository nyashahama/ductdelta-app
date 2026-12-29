enum ReportAction {
    case hidden, done, waiting, save, close
}

// The footer lives outside the scrolling form. Tie its availability to the
// loaded equipment and revision so it cannot outlive the editable report.
func reportAction(_ route: Route, _ data: Record, ready: Bool, issue: String, changed: Bool, wait: Int)
    -> ReportAction
{
    guard !route.id.isEmpty, data.id == route.id, !route.context.isEmpty, data.str("asset_id") == route.context,
        data.int("version") == route.version
    else { return .hidden }
    if route.page == .repair { return ready ? .close : .hidden }
    guard route.page == .edit, issue.isEmpty else { return .hidden }
    if !changed { return .done }
    return wait > 0 ? .waiting : .save
}

// Only the technician’s work makes a draft. Version and visit markers can
// survive after the last typed character is removed.
func emptyRepair(_ fields: [String: String]) -> Bool {
    fields.allSatisfy { ["_fixCount", "_evidence"].contains($0.key) || $0.value.trimmed.isEmpty }
}

struct RepairPrompt {
    let label: String, shortLabel: String, confirmation: String, status: String
    let canKeepOpen: Bool
    init(_ job: Record, offline: Bool, saved: Bool, saving: Bool, failed: Bool, drafts: Record = [:]) {
        label = offline ? ReportStrings.saveOffline : ReportStrings.confirmAndClose
        shortLabel = offline ? ReportStrings.saveLater : ReportStrings.close
        let session = job.obj("session")
        canKeepOpen = !["active", "concluded"].contains(session.str("status"))
        let message = offline ? ReportStrings.offlineInfo : ReportStrings.reviewInfo
        let key = Route(.visit, session.id, job.id).draft
        if !canKeepOpen, !session.id.isEmpty, !job.id.isEmpty,
            let visit = drafts[key] as? [String: String], VisitDraftSummary(visit).safety
        {
            confirmation = [EndVisitStrings.unsentSafety, ReportStrings.closingDiscards, message].joined(
                separator: " ")
        } else {
            confirmation = message
        }
        if failed {
            status = DraftStrings.notSaved
        } else if saving {
            status = NewJobStrings.saving
        } else if saved {
            status = ReportStrings.draftSaved
        } else {
            status = offline ? ReportStrings.offlineDraft : ""
        }
    }
}

// Measure the space beside the keyboard control, after padding, in the
// user's own text size. The full action stays in the confirmation dialog.
func compactReport(_ typing: Bool, _ availableWidth: Double, _ height: Double, _ size: Double) -> Bool {
    typing && (availableWidth < 10 * size || height < 18 * size)
}

func repairLines(_ lines: Int, _ viewport: Double, _ line: Double, _ warning: Double) -> Int {
    if lines == 1 { return 1 }
    if viewport <= 0 { return 8 }
    // One label, the vertical padding, and the gap before the correction.
    return min(8, max(1, Int((viewport - line - 34 - warning - (warning > 0 ? 6 : 0)) / max(1, line))))
}

// Coordinates in the space between the header and the fixed report action.
// A group taller than the available space still scrolls freely by hand.
func clippedCorrection(top: Double, height: Double, viewport: Double) -> Bool {
    guard height > 0, height <= viewport else { return false }
    // Protect the last line from the divider when centering leaves
    // eight points on either side. Keep a near-full-height group usable.
    let clearance = viewport - height >= 16 ? 8.0 : 0.0
    return top < 0 || top + height > viewport - clearance
}

// Only a correction that fits as a whole can be brought into view.
// The keyboard may finish moving the caret after the focus scroll.
struct ReportScroll {
    // Bounded checks at 160, 480 and 980 ms, even when the keyboard
    // restores the same caret offset between layout samples.
    static let settleDelays: [Duration] = [.milliseconds(160), .milliseconds(320), .milliseconds(500)]

    struct Adjustment: Equatable, Sendable {
        let field: String
        // A later keyboard movement can obscure a different part of the
        // same group. Ignore subpoint motion while it settles.
        private let distance: Double

        init?(_ field: String, top: Double, height: Double, viewport: Double) {
            guard clippedCorrection(top: top, height: height, viewport: viewport) else { return nil }
            self.field = field
            distance = (top + (height - viewport) / 2).rounded()
        }
    }

    var movedByHand = false
    private var measured: Adjustment?

    mutating func measure(_ value: Adjustment?, for field: String, focus: String?) {
        // A field that just lost focus can report its final layout after
        // its replacement has already asked to be shown.
        if field == focus {
            measured = movedByHand ? nil : value
        } else if measured?.field == field {
            measured = nil
        }
    }

    func adjustment(for focus: String?) -> Adjustment? {
        guard !movedByHand, measured?.field == focus else { return nil }
        return measured
    }
}

// The confirmation is a preview. Keep the safety and delivery message first.
// Never include notes, old evidence or the answer from an inactive choice.
func repairReview(_ fields: [String: String], _ message: String) -> String {
    var lines = [message]
    func append(_ label: String, _ key: String) {
        let value = visitSymptomPreview(fields[key] ?? "")
        if !value.isEmpty { lines.append(label + "\n" + value) }
    }
    append(ReportStrings.cause, "root_cause")
    append(ReportStrings.work, "action")
    if let (key, label) = serviceResults.first(where: { $0.0 == fields["result"] }) {
        if (fields[key] ?? "").trimmed.isEmpty { lines.append(label) } else { append(label, key) }
    }
    return lines.joined(separator: "\n\n")
}
