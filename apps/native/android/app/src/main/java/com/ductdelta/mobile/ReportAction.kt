package com.ductdelta.mobile

enum class ReportAction {
    HIDDEN,
    DONE,
    WAITING,
    SAVE,
    CLOSE,
}

// The footer lives outside the scrolling form. Tie its availability to the
// loaded equipment and revision so it cannot outlive the editable report.
fun reportAction(
    route: Route,
    data: Record,
    ready: Boolean,
    issue: String,
    changed: Boolean,
    wait: Int,
): ReportAction {
    if (
        route.id.isBlank() ||
            data.id != route.id ||
            route.context.isBlank() ||
            data.str("asset_id") != route.context ||
            data.int("version") != route.version
    )
        return ReportAction.HIDDEN
    if (route.page == Page.REPAIR) return if (ready) ReportAction.CLOSE else ReportAction.HIDDEN
    if (route.page != Page.EDIT || issue.isNotEmpty()) return ReportAction.HIDDEN
    if (!changed) return ReportAction.DONE
    return if (wait > 0) ReportAction.WAITING else ReportAction.SAVE
}

// Version and visit markers can survive after the last typed character
// is removed. Only the technician’s work makes a draft.
fun emptyRepair(fields: Map<String, String>) =
    fields.all { it.key in listOf("_fixCount", "_evidence") || it.value.isBlank() }

class RepairPrompt(
    job: Record,
    offline: Boolean,
    saved: Boolean,
    saving: Boolean,
    failed: Boolean,
) {
    val label = if (offline) "Save report offline" else "Confirm and close"
    val shortLabel = if (offline) "Save offline" else "Close job"
    val confirmation =
        if (offline)
            "This report will send when you reconnect. The job stays open until the server confirms the repair."
        else
            "Check the equipment, work and service result before sending this report and closing the job."
    val canKeepOpen = job.obj("session").str("status") !in listOf("active", "concluded")
    val status =
        when {
            failed -> "Draft not saved"
            saving -> "Saving draft…"
            saved -> "Draft saved on this phone. Nothing sent."
            offline -> "Offline. Drafts stay on this phone until you save the report."
            else -> ""
        }

    // Keep a single line above the fields while the keyboard is up.
    // Autosaving must not shift the cursor behind the header.
    val typingStatus =
        when {
            failed || saving -> status
            saved -> "Saved on phone"
            offline -> "Offline"
            else -> "No saved draft"
        }
}

// Size the available space and the scaled action text in the same units.
// The full action stays in the confirmation dialog.
fun compactReport(typing: Boolean, availableWidth: Int, height: Int, size: Int) =
    typing && (availableWidth < 10 * size || height < 18 * size)
