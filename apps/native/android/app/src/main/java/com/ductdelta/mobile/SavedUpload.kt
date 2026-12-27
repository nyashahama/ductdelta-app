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
        Copy("Open the assigned work order to check the job and visit before reviewing this file.")
        return
    }
    if (photo) {
        Action(
            if (expanded) "Hide photo" else recovery?.title ?: "Review saved photo",
            false,
            if (expanded) Icons.Default.KeyboardArrowUp else Icons.Default.KeyboardArrowDown,
        ) {
            available = null
            expanded = !expanded
        }
        if (expanded) {
            if (available == false) Alert("The original photo is missing from this phone.")
            else MediaImage(row.id, "", queued = row, queuedState = { available = it })
        }
    }
    if (recovery != null && snapshot != null && snapshot.retryID == row.id) {
        val report =
            if (recovery.report.isEmpty()) ""
            else "The waiting repair report will follow this unit."
        if (report.isNotEmpty()) Copy(report, Ink, 16, true)
        if (workspace.offline) Copy("Connect to send this change.")
        if (expanded && available == false && recovery.target == CaptureTarget.PLATE) {
            val details = conflictReview(row)?.text.orEmpty()
            val message =
                listOf(
                        details,
                        "Save the unit and link it to this work order without its nameplate photo?",
                        report,
                    )
                    .filter { it.isNotBlank() }
                    .joinToString("\n\n")
            Confirm("Save without photo", message, enabled = enabled) {
                perform {
                    workspace.retryCapture(snapshot, withoutPhoto = true)
                    refresh()
                }
            }
        } else if (!photo || available == true) {
            Action("Try again", icon = Icons.Default.Refresh, enabled = enabled) {
                perform {
                    workspace.retryCapture(snapshot)
                    refresh()
                }
            }
        }
    } else if (recovery != null && !recovery.canRetry && row.int("status") == 404)
        Copy("This step is no longer current. You can review the file here.")
}

@Composable
fun FieldModel.WaitingReport(row: Record, snapshot: QueueReview) {
    val text = conflictReview(row.adding(obj("error" to "Waiting")))?.text.orEmpty()
    Copy(
        "This repair is waiting for its unit. Review the report separately before removing the unit."
    )
    if (text.isNotEmpty()) {
        SelectionContainer { Copy(text, Ink) }
        ClipboardAction("Copy waiting report", text)
    }
    val receipt =
        if (row.flag("awaiting_confirmation")) " The server may already have received a copy."
        else ""
    Confirm(
        "Discard waiting report",
        "Remove this repair report from this phone? The unit and its job link stay saved." +
            receipt,
        true,
    ) {
        perform { workspace.discardHeldReport(snapshot) }
    }
}
