package com.ductdelta.mobile

object SyncStrings {
    const val offlineTitle = "Sync · Offline"
    const val waiting = "Waiting"
    const val attention = "Needs attention"
    const val drafts = "Drafts"
    const val recordings = "Saved recordings"
    const val sent = "All changes sent"
    const val noneWaiting = "No changes waiting"
    const val onlyHere = "Only on this phone"
    const val offline = "Offline · Changes are saved on this phone."
    const val now = "Sync now"
    const val awaiting = "Awaiting confirmation"
    const val queued = "Waiting to send"
    const val dismissCancellation = "Dismiss cancellation"
    const val confirmDismiss =
        "Remove this refused cancellation? The job and all other changes stay."
    const val transcriptPending = "Saved. Waiting for a transcript. You can type instead."
    const val moveToDraft = "Move to draft"
    const val confirmMove =
        "Move this rejected work into an editable draft? Any linked unit selection moves with it. Nothing is sent."
    const val retry = "Retry this change"
    const val removeFile = "This also removes its file from this phone."
    const val paused = "Guidance stays paused for safety."
    const val keepOthers = "Your other changes and drafts stay saved. This cannot be undone."
    const val discardEnd = "Discard end request"
    const val saved = "Saved on this phone. Waiting to sync."
    const val newUnit = "New unit"
    const val edits = "Report edits"
    const val repairReport = "Unsent repair report"
    const val selectUnit = "Unit selection"
    const val jobChange = "Job change"
    const val decision = "Diagnosis decision"
    const val change = "Unsent change"
    const val empty = "No waiting changes or drafts."
    const val discardChange = "Discard this change"
    const val related = "Related changes"
    const val serverWarning =
        "Removing the local copy cannot undo work the server may already have received."
    const val irreversible = "This cannot be undone."
    const val keepReading = "Unsent readings return to Saved drafts."
    const val removeSite = "The new job’s saved site choice will also be removed."
    const val changed = "The saved changes have moved. Review Sync again."
    const val checkAssignment =
        "Open the assigned work order to check the job and visit before reviewing this file."
    const val hidePhoto = "Hide photo"
    const val viewPhoto = "Review saved photo"
    const val missingPhoto = "The original photo is missing from this phone."
    const val waitingUnit = "The waiting repair report will follow this unit."
    const val reconnect = "Connect to send this change."
    const val confirmWithoutPhoto =
        "Save the unit and link it to this work order without its nameplate photo?"
    const val withoutPhoto = "Save without photo"
    const val stepChanged = "This step is no longer current. You can review the file here."
    const val reviewRepair =
        "This repair is waiting for its unit. Review the report separately before removing the unit."
    const val copyWaiting = "Copy waiting report"
    const val discardWaiting = "Discard waiting report"
    const val confirmDiscardWaiting =
        "Remove this repair report from this phone? The unit and its job link stay saved."
    const val viewing = "Viewing saved work"
    const val nameplateMissing = "Nameplate unavailable. Remove it or take a new photo."
    const val unsentChanged = "The unsent report changed. Review it again in Sync."
    const val chooseResult = "Choose a result and enter a new service check or reason."
    const val jobChanged = "The job, equipment or report changed. Review Sync again."
    const val workChanged =
        "The work changed or already has a draft. Review the latest details before editing."
    const val checkRepair = "Review the waiting repair report first."
    const val unitChanged = "The unit or photo changed. Review Sync again."
    const val reconnectUpload = "Connect before trying this upload again."
    const val missingFile = "The original file is missing from this phone."
    const val mismatchedRecord = "This record does not match the request."
    const val assignmentChanged = "The assignment or photo changed. Review Sync again."
    const val photoUnavailable = "Photo unavailable. Review your photos and try again."
    const val attachmentUnavailable =
        "Attachment unavailable. Check the original or discard this change."
    const val moved = "Work moved. Reconnect to finish clearing the earlier copy."
    const val earlierMissing = "The earlier attachment is unavailable. Review this change."
    const val receiptWarning = "The server may already have received a copy."

    fun changes(count: Int) = if (count == 1) "1 change" else "$count changes"

    fun draftsCount(count: Int) = if (count == 1) "1 draft" else "$count drafts"

    fun attachments(count: Int) = if (count == 1) "1 attachment" else "$count attachments"

    fun issues(count: Int) = if (count == 1) "1 needs attention" else "$count need attention"

    fun toReview(count: Int) = "$count to review"

    fun waitingCount(count: Int) = "$count waiting"

    fun sentAt(time: String) = "Last sent $time"

    fun retryAfter(seconds: Int) = "The server asked us to wait. Retrying in $seconds s."

    fun connected(company: String) = "Connected to $company"

    fun discardItem(item: String) = "Discard this $item"

    fun savedDrafts(count: Int) = if (count == 1) "1 saved draft" else "$count saved drafts"

    fun summary(changes: String, drafts: String) = "$changes waiting to sync · $drafts"

    fun discardAll(count: Int) = "Discard all $count changes"

    fun removeAll(count: Int) = "Remove all $count listed changes for this record?"

    fun waitingLabel(count: Int) = "Waiting, $count"

    fun attentionLabel(count: Int) = "Needs attention, $count"

    fun draftsLabel(count: Int) = "Drafts, $count"

    fun offlineSummary(details: String) = "Offline · $details"
}
