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
            copy(SyncStrings.checkAssignment)
        } else {
            if photo {
                action(
                    expanded ? SyncStrings.hidePhoto : recovery?.title ?? SyncStrings.viewPhoto,
                    primary: false, symbol: expanded ? "chevron.up" : "chevron.down"
                ) {
                    available = nil
                    expanded.toggle()
                }
                if expanded {
                    if available == false {
                        warning(SyncStrings.missingPhoto)
                    } else {
                        MediaImage(
                            workspace: work, id: row.id, address: "", queued: row, queuedState: { available = $0 })
                    }
                }
            }
            if let recovery, let snapshot, snapshot.retryID == row.id {
                let report = recovery.report.isEmpty ? "" : SyncStrings.waitingUnit
                if !report.isEmpty { copy(report, .ink, 16, true) }
                if work.offline { copy(SyncStrings.reconnect) }
                if expanded && available == false && recovery.target == .plate {
                    let details = conflictReview(row)?.text ?? ""
                    let message = [
                        details, SyncStrings.confirmWithoutPhoto,
                        report,
                    ].joinedNonEmpty("\n\n")
                    Confirm(SyncStrings.withoutPhoto, message) {
                        send(snapshot, withoutPhoto: true)
                    }.disabled(!enabled)
                } else if !photo || available == true {
                    action(CommonStrings.tryAgain, symbol: "arrow.clockwise", enabled: enabled) { send(snapshot) }
                }
            } else if let recovery, !recovery.canRetry, row.int("status") == 404 {
                copy(SyncStrings.stepChanged)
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
        let text = conflictReview(row.adding(["error": SyncStrings.waiting]))?.text ?? ""
        copy(SyncStrings.reviewRepair)
        if !text.isEmpty {
            copy(text, .ink).textSelection(.enabled)
            CopyButton(SyncStrings.copyWaiting, text)
        }
        let receipt =
            row.flag("awaiting_confirmation")
            ? " " + SyncStrings.receiptWarning : ""
        Confirm(
            SyncStrings.discardWaiting,
            SyncStrings.confirmDiscardWaiting + receipt,
            danger: true
        ) {
            m.perform { try m.workspace.discardHeldReport(snapshot) }
        }
    }
}
