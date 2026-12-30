package com.ductdelta.mobile

import java.io.IOException
import java.time.ZoneId

data class DraftChoice(val route: Route?, val detail: String) {
    val title
        get() =
            when (route?.page) {
                null -> DraftStrings.saved
                Page.JOB -> DraftStrings.repair
                else -> route.page.title
            }

    val removalContext
        get() = listOf(title, detail).filter { it.isNotBlank() }.joinToString("\n")
}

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
                    draft.str("unit") in measurementUnits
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
    val jobFirst: Boolean = false,
) {
    val key
        get() = route.draft

    val job
        get() = if (route.page in listOf(Page.READING, Page.VISIT)) route.context else route.id

    val group
        get() = route.page.name + "\n" + heading.lowercase()
}

// Work from the same authorized job projection as Day. Never pull the
// serial from the old draft or use a fault or a reading as its title.
private fun Workspace.draftLabel(route: Route, draft: Record, step: Int): DraftLabel? {
    val visit = route.page in listOf(Page.VISIT, Page.READING)
    var id = if (visit) route.context else route.id
    var note = ""
    if (route.page == Page.EDIT) {
        val report =
            try {
                cached(route.path)
            } catch (_: IOException) {
                return null
            }
        if (
            !readableReport(report, route.id) ||
                report.str("asset_id") != route.context ||
                report.int("version") < route.version ||
                draft.str("_editContext") != reportEditContext(report)
        )
            return null
        val (job, blocked) = reportContext(report.str("job_id")) ?: return null
        val link = reportHistory(job, profile, report, blocked)?.source ?: return null
        id = link.job
        note =
            joined(
                if (link.total > 1) link.label else "",
                if (report.int("version") > route.version) ReportStrings.changedTitle
                else DraftStrings.unsentEdits,
            )
    }
    if (route.page in listOf(Page.NEW, Page.HELP, Page.REPLY)) return null
    val saved =
        try {
            cached("/jobs/$id")
        } catch (_: IOException) {
            return null
        }
    val job = withJobSite(jobView(if (saved.length() == 0) obj("id" to id) else saved, queue))
    val user = profile.obj("user").id
    // Only the local queue can establish a new job without an assignee.
    val creating =
        saved.length() == 0 &&
            job.str("assigned_to").isEmpty() &&
            job.str("pending_creation").isNotEmpty() &&
            !job.flag("refused")
    val asset = job.obj("asset")
    val assignee = job.obj("assignee")
    if (
        job.id != id ||
            job.str("assigned_to") != user && !creating ||
            assignee.length() > 0 && (assignee.id != user || !assignee.flag("active")) ||
            listOf(saved, job, asset, assignee, job.obj("session")).any { !sameCompany(it, profile) } ||
            saved.flag("refused") ||
            asset.flag("refused") ||
            assignee.flag("refused")
    )
        return null
    val unit = job.str("asset_id")
    if (visit && job.obj("session").id != route.id) return null
    val expectsUnit = route.page in listOf(Page.START, Page.REPAIR, Page.PLAN)
    if (expectsUnit && unit.isNotEmpty() && route.context != unit)
        return DraftLabel(route, DraftStrings.unitChanged, "", "", "")
    if (route.page == Page.EDIT && unit != route.context) return null
    if (asset.id != unit) return null
    val ref = singleLine(job.str("external_ref"))
    val site = singleLine(asset.str("site_name"))
    if (expectsUnit && unit.isEmpty() && route.context.isNotEmpty()) note = JobStrings.checkUnit
    if (route.page == Page.READING)
        note = if (step > 0) DraftStrings.step(step) else DraftStrings.checkVisit
    if (route.page == Page.REPAIR && guidedRepair { draft.str(it) })
        note = joined(note, DraftStrings.originalVisit)
    else if (route.page == Page.REPAIR && unit.isNotEmpty() && earlierRepair(route) != null)
        note = JobStrings.earlierRepair
    val heading = joined(ref, site)
    val serial = if (unit.isEmpty()) "" else singleLine(asset.str("serial"))
    return DraftLabel(
        route,
        heading,
        serial,
        job.str("opened_at"),
        note,
        jobFirst =
            route.page == Page.REPAIR &&
                unit.isEmpty() &&
                !job.flag("pending") &&
                earlierRepair(route) != null,
    )
}

fun Workspace.draftChoices(zone: ZoneId): Map<String, DraftChoice> {
    if (!signedIn || updateRequired || !validSession(origin, profile)) return emptyMap()
    val choices = mutableMapOf<String, DraftChoice>()
    val labels = mutableListOf<DraftLabel>()
    val sessions = mutableMapOf<String, Record>()
    for (key in drafts.keys()) {
        if (key.startsWith("earlier:")) continue
        val draft = drafts.obj(key)
        val route = draftRoute(key, draft)
        if (route == null) {
            choices[key] = DraftChoice(null, DraftStrings.cannotOpen)
            continue
        }
        var step = 0
        if (route.page == Page.READING) {
            val session =
                sessions.getOrPut(route.id) {
                    try {
                        cached(route.path)
                    } catch (_: IOException) {
                        obj()
                    }
                }
            if (session.rows("events").isNotEmpty()) {
                val card = savedStep(route, draft, session)
                if (card == null) {
                    choices[key] = DraftChoice(null, DraftStrings.checkStep)
                    continue
                }
                step = card.int("step")
            }
        }
        val label = draftLabel(route, draft, step)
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
            val calls = sameUnit.distinctBy { it.job }
            val dates =
                if (calls.size > 1)
                    visitDates(calls.map { obj("id" to it.job, "opened_at" to it.opened) }, zone)
                else emptyMap()
            for (row in sameUnit) {
                val showSerial = group.size > 1 || row.heading.isEmpty()
                val details =
                    listOf(
                        row.heading,
                        if (showSerial && row.serial.isNotEmpty())
                            UnitStrings.shortSerial(row.serial)
                        else "",
                        dates[row.job].orEmpty(),
                        row.note,
                    )
                choices[row.key] =
                    DraftChoice(
                        if (row.jobFirst) Route(Page.JOB, row.job) else row.route,
                        details
                            .filter { it.isNotBlank() }
                            .joinToString("\n")
                            .ifEmpty { DraftStrings.checkJob },
                    )
            }
        }
    }
    // Some drafts have no verified site or share the same work order.
    // Use the displayed order without revealing the contents of either form.
    val groups = choices.keys.groupBy { choices.getValue(it).removalContext.lowercase() }
    for (keys in groups.values) {
        if (keys.size < 2) continue
        for ((index, key) in orderedDraftKeys(keys.asSequence()).withIndex()) {
            val choice = choices.getValue(key)
            val position = DraftStrings.position(index + 1, keys.size)
            choices[key] = choice.copy(detail = choice.detail + "\n" + position)
        }
    }
    return choices
}
