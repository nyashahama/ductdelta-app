enum SyncStrings {
    static let offlineTitle = "Sync · Offline"
    static let waiting = "Waiting"
    static let attention = "Needs attention"
    static let drafts = "Drafts"
    static let offlineStatus = "Sync status, offline"
    static let status = "Sync status"
    static let recordings = "Saved recordings"
    static let sent = "All changes sent"
    static let noneWaiting = "No changes waiting"
    static let onlyHere = "Only on this phone"
    static let offline = "Offline · Changes are saved on this phone."
    static let now = "Sync now"
    static let awaiting = "Awaiting confirmation"
    static let queued = "Waiting to send"
    static let dismissCancellation = "Dismiss cancellation"
    static let confirmDismiss = "Remove this refused cancellation? The job and all other changes stay."
    static let transcriptPending = "Saved. Waiting for a transcript. You can type instead."
    static let moveToDraft = "Move to draft"
    static let confirmMove =
        "Move this rejected work into an editable draft? Any linked unit selection moves with it. Nothing is sent."
    static let retry = "Retry this change"
    static let removeFile = "This also removes its file from this phone."
    static let paused = "Guidance stays paused for safety."
    static let keepOthers = "Your other changes and drafts stay saved. This cannot be undone."
    static let discardEnd = "Discard end request"
    static let saved = "Saved on this phone. Waiting to sync."
    static let newUnit = "New unit"
    static let edits = "Report edits"
    static let repairReport = "Unsent repair report"
    static let selectUnit = "Unit selection"
    static let jobChange = "Job change"
    static let decision = "Diagnosis decision"
    static let change = "Unsent change"
    static let empty = "No waiting changes or drafts."
    static let discardChange = "Discard this change"
    static let related = "Related changes"
    static let serverWarning = "Removing the local copy cannot undo work the server may already have received."
    static let irreversible = "This cannot be undone."
    static let keepReading = "Unsent readings return to Saved drafts."
    static let removeSite = "The new job’s saved site choice will also be removed."
    static let changed = "The saved changes have moved. Review Sync again."
    static let checkAssignment =
        "Open the assigned work order to check the job and visit before reviewing this file."
    static let hidePhoto = "Hide photo"
    static let viewPhoto = "Review saved photo"
    static let missingPhoto = "The original photo is missing from this phone."
    static let waitingUnit = "The waiting repair report will follow this unit."
    static let reconnect = "Connect to send this change."
    static let confirmWithoutPhoto = "Save the unit and link it to this work order without its nameplate photo?"
    static let withoutPhoto = "Save without photo"
    static let stepChanged = "This step is no longer current. You can review the file here."
    static let reviewRepair =
        "This repair is waiting for its unit. Review the report separately before removing the unit."
    static let copyWaiting = "Copy waiting report"
    static let discardWaiting = "Discard waiting report"
    static let confirmDiscardWaiting =
        "Remove this repair report from this phone? The unit and its job link stay saved."
    static let viewing = "Viewing saved work"
    static let alreadyQueued = "This change is already waiting to sync."
    static let nameplateMissing = "Nameplate unavailable. Remove it or take a new photo."
    static let unsentChanged = "The unsent report changed. Review it again in Sync."
    static let chooseResult = "Choose a result and enter a new service check or reason."
    static let jobChanged = "The job, equipment or report changed. Review Sync again."
    static let workChanged = "The work changed or already has a draft. Review the latest details before editing."
    static let wait = "Please wait for sync to finish."
    static let checkRepair = "Review the waiting repair report first."
    static let unitChanged = "The unit or photo changed. Review Sync again."
    static let reconnectUpload = "Connect before trying this upload again."
    static let missingFile = "The original file is missing from this phone."
    static let mismatchedRecord = "This record does not match the request."
    static let attachmentError = "Couldn’t save this attachment."
    static let assignmentChanged = "The assignment or photo changed. Review Sync again."
    static let photoUnavailable = "Photo unavailable. Review your photos and try again."
    static let attachmentUnavailable = "Attachment unavailable. Check the original or discard this change."
    static let moved = "Work moved. Reconnect to finish clearing the earlier copy."
    static let earlierMissing = "The earlier attachment is unavailable. Review this change."
    static let receiptWarning = "The server may already have received a copy."

    static func changes(_ count: Int) -> String {
        count == 1 ? "1 change" : "\(count) changes"
    }

    static func draftsCount(_ count: Int) -> String {
        count == 1 ? "1 draft" : "\(count) drafts"
    }

    static func attachments(_ count: Int) -> String {
        count == 1 ? "1 attachment" : "\(count) attachments"
    }

    static func issues(_ count: Int) -> String {
        count == 1 ? "1 needs attention" : "\(count) need attention"
    }

    static func waitingCount(_ count: Int) -> String {
        "\(count) waiting"
    }

    static func sentAt(_ time: String) -> String {
        "Last sent \(time)"
    }

    static func retryAfter(_ seconds: Int) -> String {
        "The server asked us to wait. Retrying in \(seconds) s."
    }

    static func connected(_ company: String) -> String {
        "Connected to \(company)"
    }

    static func discardItem(_ item: String) -> String {
        "Discard this \(item)"
    }

    static func savedDrafts(_ count: Int) -> String {
        count == 1 ? "1 saved draft" : "\(count) saved drafts"
    }

    static func summary(_ changes: String, _ drafts: String) -> String {
        "\(changes) waiting to sync · \(drafts)"
    }

    static func discardAll(_ count: Int) -> String {
        "Discard all \(count) changes"
    }

    static func removeAll(_ count: Int) -> String {
        "Remove all \(count) listed changes for this record?"
    }

    static func waitingLabel(_ count: Int) -> String {
        "Waiting, \(count)"
    }

    static func attentionLabel(_ count: Int) -> String {
        "Needs attention, \(count)"
    }

    static func draftsLabel(_ count: Int) -> String {
        "Drafts, \(count)"
    }

    static func offlineSummary(_ details: String) -> String {
        "Offline · \(details)"
    }
}
