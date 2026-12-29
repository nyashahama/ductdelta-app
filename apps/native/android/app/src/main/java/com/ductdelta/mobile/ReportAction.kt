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
    drafts: Record = obj(),
) {
    val label = if (offline) ReportStrings.saveOffline else ReportStrings.confirmAndClose
    val shortLabel = if (offline) ReportStrings.saveLater else ReportStrings.close
    val canKeepOpen = job.obj("session").str("status") !in listOf("active", "concluded")
    val confirmation: String

    init {
        val session = job.obj("session")
        val message = if (offline) ReportStrings.offlineInfo else ReportStrings.reviewInfo
        val key = Route(Page.VISIT, session.id, job.id).draft
        val safety =
            !canKeepOpen &&
                session.id.isNotEmpty() &&
                job.id.isNotEmpty() &&
                drafts.optJSONObject(key)?.let { visit ->
                    val values = visit.keys().asSequence().associateWith { visit.str(it) }
                    VisitDraftSummary(values).safety
                } == true
        confirmation =
            if (safety)
                listOf(EndVisitStrings.unsentSafety, ReportStrings.closingDiscards, message)
                    .joinToString(" ")
            else message
    }

    val status =
        when {
            failed -> DraftStrings.notSaved
            saving -> NewJobStrings.saving
            saved -> ReportStrings.draftSaved
            offline -> ReportStrings.offlineDraft
            else -> ""
        }

    // Keep a single line above the fields while the keyboard is up.
    // Autosaving must not shift the cursor behind the header.
    val typingStatus =
        when {
            failed || saving -> status
            saved -> ReportStrings.localDraft
            offline -> CommonStrings.offline
            else -> ReportStrings.noDraft
        }
}

// Size the available space and the scaled action text in the same units.
// The full action stays in the confirmation dialog.
fun compactReport(typing: Boolean, availableWidth: Int, height: Int, size: Int) =
    typing && (availableWidth < 10 * size || height < 18 * size)

// Never include notes, old evidence or the answer from an inactive choice.
fun repairReview(fields: Map<String, String>): List<Pair<String, String>> {
    val items = mutableListOf<Pair<String, String>>()
    fun preview(label: String, key: String) {
        val value = visitSymptomPreview(fields[key].orEmpty())
        if (value.isNotEmpty()) items.add(label to value)
    }
    preview(ReportStrings.cause, "root_cause")
    preview(ReportStrings.work, "action")
    serviceResults.firstOrNull { it.first == fields["result"] }?.let { (key, label) ->
        if (fields[key].isNullOrBlank()) items.add(label to "") else preview(label, key)
    }
    return items
}
