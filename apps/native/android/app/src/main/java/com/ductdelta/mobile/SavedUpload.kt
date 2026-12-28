package com.ductdelta.mobile

import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.KeyboardArrowDown
import androidx.compose.material.icons.filled.KeyboardArrowUp
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.runtime.*

// Resolve a private file only after the technician asks to see that change.
@Composable
fun FieldModel.SavedUpload(row: Record, snapshot: QueueReview?) {
    val recovery = workspace.captureRecovery(row)
    val refused = row.has("capture_issue")
    val photo = row.str("blob") == "photo"
    val enabled = !workspace.offline && retrySeconds == 0
    var expanded by remember { mutableStateOf(false) }
    var available by remember { mutableStateOf<Boolean?>(null) }
    if (refused) Alert(row.str("error"), true)
    if (refused && recovery == null) {
        Copy(SyncStrings.checkAssignment)
        return
    }
    if (photo) {
        Action(
            if (expanded) SyncStrings.hidePhoto else recovery?.title ?: SyncStrings.viewPhoto,
            false,
            if (expanded) Icons.Default.KeyboardArrowUp else Icons.Default.KeyboardArrowDown,
        ) {
            available = null
            expanded = !expanded
        }
        if (expanded) {
            if (available == false) Alert(SyncStrings.missingPhoto)
            else MediaImage(row.id, "", queued = row, queuedState = { available = it })
        }
    }
    if (recovery != null && snapshot != null && snapshot.retryID == row.id) {
        val report = if (recovery.report.isEmpty()) "" else SyncStrings.waitingUnit
        if (report.isNotEmpty()) Copy(report, Ink, 16, true)
        if (workspace.offline) Copy(SyncStrings.reconnect)
        if (expanded && available == false && recovery.target == CaptureTarget.PLATE) {
            val details = conflictReview(row)?.text.orEmpty()
            val message =
                listOf(details, SyncStrings.confirmWithoutPhoto, report)
                    .filter { it.isNotBlank() }
                    .joinToString("\n\n")
            Confirm(SyncStrings.withoutPhoto, message, enabled = enabled) {
                perform {
                    workspace.retryCapture(snapshot, withoutPhoto = true)
                    refresh()
                }
            }
        } else if (!photo || available == true) {
            Action(CommonStrings.tryAgain, icon = Icons.Default.Refresh, enabled = enabled) {
                perform {
                    workspace.retryCapture(snapshot)
                    refresh()
                }
            }
        }
    } else if (recovery != null && !recovery.canRetry && row.int("status") == 404)
        Copy(SyncStrings.stepChanged)
}

@Composable
fun FieldModel.WaitingReport(row: Record, snapshot: QueueReview) {
    val text = conflictReview(row.adding(obj("error" to SyncStrings.waiting)))?.text.orEmpty()
    Copy(SyncStrings.reviewRepair)
    if (text.isNotEmpty()) {
        SelectionContainer { Copy(text, Ink) }
        ClipboardAction(SyncStrings.copyWaiting, text)
    }
    val receipt = if (row.flag("awaiting_confirmation")) " " + SyncStrings.receiptWarning else ""
    Confirm(SyncStrings.discardWaiting, SyncStrings.confirmDiscardWaiting + receipt, true) {
        perform { workspace.discardHeldReport(snapshot) }
    }
}
