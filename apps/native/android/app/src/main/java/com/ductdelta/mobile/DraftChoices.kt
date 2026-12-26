package com.ductdelta.mobile

import java.io.IOException
import java.time.ZoneId

data class DraftChoice(val route: Route?, val detail: String)

private fun draftRoute(key: String, draft: Record): Route? {
    val target = Route.fromDraft(key) ?: return null
    if (
        target.draft != key ||
            key.isEmpty() ||
            draft.length() == 0 ||
            draft.keys().asSequence().any { draft.opt(it) !is String }
    )
        return null
    if (target.page == Page.NEW) return target.takeIf { it == Route(Page.NEW) }
    if (linkID(target.id) == null) return null
    val unit = linkID(target.context) != null
    val valid =
        when (target.page) {
            Page.READING ->
                target.version > 0 &&
                    unit &&
                    draft.str("reading").isNotBlank() &&
                    draft.str("unit").isNotBlank()
            Page.VISIT -> target.version == 0 && unit
            Page.HELP,
            Page.REPLY -> target.version == 0 && target.context.isEmpty()
            Page.IDENTIFY -> target.version > 0 && target.context.isEmpty()
            Page.PLAN -> target.version > 0 && (target.context.isEmpty() || unit)
            Page.START,
            Page.REPAIR,
            Page.EDIT -> target.version > 0 && unit
            else -> false
        }
    return target.takeIf { valid }
}

private data class DraftLabel(
    val route: Route,
    val heading: String,
    val serial: String,
    val opened: String,
    val note: String,
) {
    val key
        get() = route.draft

    val group
        get() = route.page.name + "\n" + heading.lowercase()
}

// Work from the same authorized job projection as Day. Never pull the
// serial from the old draft or use a fault or a reading as its title.
private fun Workspace.draftLabel(route: Route, draft: Record): DraftLabel? {
    val visit = route.page in listOf(Page.VISIT, Page.READING)
    val id = if (visit) route.context else route.id
    if (route.page in listOf(Page.NEW, Page.HELP, Page.REPLY, Page.EDIT)) return null
    val saved =
        try {
            cached("/jobs/$id")
        } catch (_: IOException) {
            return null
        }
    val job = withJobSite(jobView(if (saved.length() == 0) obj("id" to id) else saved, queue))
    val user = profile.obj("user").id
    val assigned = job.str("assigned_to") == user && user.isNotEmpty()
    val creating = job.str("pending_creation").isNotEmpty() && !job.flag("refused")
    if (job.id != id || !(assigned || creating)) return null
    val asset = job.obj("asset")
    val unit = job.str("asset_id")
    if (visit && job.obj("session").id != route.id) return null
    val expectsUnit = route.page in listOf(Page.START, Page.REPAIR, Page.PLAN)
    if (expectsUnit && unit.isNotEmpty() && route.context != unit)
        return DraftLabel(route, "Unit changed", "", "", "")
    if (asset.id != unit) return null
    val ref = singleLine(job.str("external_ref"))
    val site = singleLine(asset.str("site_name"))
    var note = ""
    if (expectsUnit && unit.isEmpty() && route.context.isNotEmpty()) note = "Check unit"
    if (route.page == Page.READING) note = "Check " + route.version
    if (route.page == Page.REPAIR && guidedRepair { draft.str(it) })
        note = joined(note, "Review the original visit")
    val heading = joined(ref, site)
    val serial = if (unit.isEmpty()) "" else singleLine(asset.str("serial"))
    return DraftLabel(route, heading, serial, job.str("opened_at"), note)
}

fun Workspace.draftChoices(zone: ZoneId): Map<String, DraftChoice> {
    val choices = mutableMapOf<String, DraftChoice>()
    val labels = mutableListOf<DraftLabel>()
    for (key in drafts.keys()) {
        if (key.startsWith("earlier:")) continue
        val draft = drafts.obj(key)
        val route = draftRoute(key, draft)
        if (route == null) {
            choices[key] = DraftChoice(null, "This draft could not be opened.")
            continue
        }
        val label = draftLabel(route, draft)
        if (label != null) labels.add(label)
        else {
            val fields =
                if (route.page == Page.NEW)
                    Record(
                        refreshSiteChoice(draft.keys().asSequence().associateWith { draft.str(it) })
                    )
                else draft
            choices[key] = DraftChoice(route, draftPreview(route, fields))
        }
    }
    for (group in labels.groupBy { it.group }.values) {
        for (sameUnit in group.groupBy { it.serial.lowercase() }.values) {
            val dates =
                if (sameUnit.size > 1)
                    visitDates(sameUnit.map { obj("id" to it.key, "opened_at" to it.opened) }, zone)
                else emptyMap()
            for (row in sameUnit) {
                val showSerial = group.size > 1 || row.heading.isEmpty()
                val details =
                    listOf(
                        row.heading,
                        if (showSerial && row.serial.isNotEmpty()) "S/N " + row.serial else "",
                        dates[row.key].orEmpty(),
                        row.note,
                    )
                choices[row.key] =
                    DraftChoice(
                        row.route,
                        details
                            .filter { it.isNotBlank() }
                            .joinToString("\n")
                            .ifEmpty { "Check job" },
                    )
            }
        }
    }
    return choices
}
