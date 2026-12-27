import SwiftUI

/// Resolve a private file only after the technician asks to see that change.
struct SavedUpload: View {
    let m: FieldModel
    let row: Record
    let snapshot: QueueReview?
    @State private var expanded = false
    @State private var available: Bool?

    var body: some View {
        let work = m.workspace
        let recovery = work.captureRecovery(row)
        let refused = row["capture_issue"] != nil
        let photo = row.str("blob") == "photo"
        let enabled = !work.offline && m.retrySeconds == 0
        if refused { warning(row.str("error"), danger: true) }
        if refused && recovery == nil {
            copy("Open the assigned work order to check the job and visit before reviewing this file.")
        } else {
            if photo {
                action(
                    expanded ? "Hide photo" : recovery?.title ?? "Review saved photo",
                    primary: false, symbol: expanded ? "chevron.up" : "chevron.down"
                ) {
                    available = nil
                    expanded.toggle()
                }
                if expanded {
                    if available == false {
                        warning("The original photo is missing from this phone.")
                    } else {
                        MediaImage(
                            workspace: work, id: row.id, address: "", queued: row, queuedState: { available = $0 })
                    }
                }
            }
            if let recovery, let snapshot, snapshot.retryID == row.id {
                let report = recovery.report.isEmpty ? "" : "The waiting repair report will follow this unit."
                if !report.isEmpty { copy(report, .ink, 16, true) }
                if work.offline { copy("Connect to send this change.") }
                if expanded && available == false && recovery.target == .plate {
                    let details = conflictReview(row)?.text ?? ""
                    let message = [
                        details, "Save the unit and link it to this work order without its nameplate photo?",
                        report,
                    ].joinedNonEmpty("\n\n")
                    Confirm("Save without photo", message) {
                        send(snapshot, withoutPhoto: true)
                    }.disabled(!enabled)
                } else if !photo || available == true {
                    action("Try again", symbol: "arrow.clockwise", enabled: enabled) { send(snapshot) }
                }
            } else if let recovery, !recovery.canRetry, row.int("status") == 404 {
                copy("This step is no longer current. You can review the file here.")
            }
        }
    }

    private func send(_ review: QueueReview, withoutPhoto: Bool = false) {
        m.perform {
            try await m.workspace.retryCapture(review, withoutPhoto: withoutPhoto)
            try await m.refresh()
        }
    }
}

struct WaitingReport: View {
    let m: FieldModel
    let row: Record
    let snapshot: QueueReview

    var body: some View {
        let text = conflictReview(row.adding(["error": "Waiting"]))?.text ?? ""
        copy("This repair is waiting for its unit. Review the report separately before removing the unit.")
        if !text.isEmpty {
            copy(text, .ink).textSelection(.enabled)
            CopyButton("Copy waiting report", text)
        }
        let receipt =
            row.flag("awaiting_confirmation")
            ? " The server may already have received a copy." : ""
        Confirm(
            "Discard waiting report",
            "Remove this repair report from this phone? The unit and its job link stay saved." + receipt,
            danger: true
        ) {
            m.perform { try m.workspace.discardHeldReport(snapshot) }
        }
    }
}
