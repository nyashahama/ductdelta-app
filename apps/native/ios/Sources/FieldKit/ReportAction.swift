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
    return top < 0 || top + height > viewport
}
