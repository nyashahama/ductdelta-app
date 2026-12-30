package com.ductdelta.mobile

// Keep the full label, including safety actions. A pinned card should still
// leave a list to swipe after the tabs, network status and header are drawn.
internal fun scrollDayShortcut(page: Page, height: Float, body: Float): Boolean =
    (page == Page.LIBRARY || page == Page.PROFILE) && height < maxOf(460f, 25 * body)

// Keep the list anchored until the first matching visit can show its shortcut.
// This uses the same two identifiers as watchDay. A failed read is terminal.
internal fun awaitingDayVisit(order: Record, visit: Record, failed: Boolean): Boolean {
    if (failed || !validReportSession(order.id)) return false
    val id = order.obj("session").id
    return validReportSession(id) && (visit.id != id || visit.str("job_id") != order.id)
}

data class DayResume(
    val action: DayShortcut,
    val title: String,
    val siteTitle: String,
    val orderReference: String?,
    val preview: String,
    val warnings: List<String>,
    val stopped: Boolean,
    val visit: Record,
)

// The dock and the card share the same visit, including queued answers,
// local safety stops and any newer step count from the work order.
fun Workspace.dayResume(order: Record, snapshot: Record, stage: String): DayResume? {
    val user = profile.obj("user").id
    if (!signedIn || updateRequired || snapshot.length() == 0) return null
    val job = chooseDayJob(listOf(order), user, queue) ?: return null
    val visit = displayVisit(keepingSteps(snapshot, job.obj("session")))
    val action = dayShortcut(job, visit, user, drafts, queue) ?: return null
    val siteTitle = visitUnit(job.obj("asset")).title
    val reference = job.str("external_ref")
    val title = joined(reference, siteTitle)
    val orderReference =
        reference.takeIf {
            action.route.page != Page.SYNC &&
                it.isNotBlank() &&
                it.none { ch -> ch in "\r\n\u000B\u000C\u0085\u2028\u2029" }
        }
    val stopped = visit.rows("events").any(::safetyStop)
    val warnings =
        if (stopped || missingStep(visit)) emptyList()
        else currentCard(visit)?.strings("safety").orEmpty()
    return DayResume(
        action, title, siteTitle, orderReference, visitPreview(visit, stage), warnings, stopped, visit
    )
}
