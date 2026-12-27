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
    init(_ job: Record, offline: Bool, saved: Bool, saving: Bool, failed: Bool) {
        label = offline ? "Save report offline" : "Confirm and close"
        shortLabel = offline ? "Save offline" : "Close job"
        confirmation =
            offline
            ? "This report will send when you reconnect. The job stays open until the server confirms the repair."
            : "Check the equipment, work and service result before sending this report and closing the job."
        canKeepOpen = !["active", "concluded"].contains(job.obj("session").str("status"))
        if failed {
            status = "Draft not saved"
        } else if saving {
            status = "Saving draft…"
        } else if saved {
            status = "Draft saved on this phone. Nothing sent."
        } else {
            status = offline ? "Offline. Drafts stay on this phone until you save the report." : ""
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
