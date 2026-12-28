package com.ductdelta.mobile

import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale

// DayResume already merges pending events into the confirmed log. Compare
// their device times with the last server event in sequence order.
fun dayActivity(visit: Record, drafts: Record): Instant? {
    var latest: Instant? = null
    for (row in visit.rows("events").asReversed()) {
        val pending = row.flag("pending")
        val time = row.str(if (pending) "client_created_at" else "created_at")
        val saved = runCatching { Instant.parse(time) }.getOrNull() ?: continue
        latest = maxOf(latest ?: saved, saved)
        if (!pending) break
    }
    if (drafts.length() == 0) return latest
    val card = currentCard(visit)?.takeIf { it.str("kind") == "test" } ?: return latest
    val reading = Route(Page.READING, visit.id, visit.str("job_id"), card.int("seq"))
    val draft = drafts.obj(reading.draft)
    if (draft.str("reading").isBlank()) return latest
    val saved = runCatching { Instant.parse(draft.str("_saved_at")) }.getOrNull() ?: return latest
    return maxOf(latest ?: saved, saved)
}

fun Workspace.daySavedTime(resume: DayResume, now: Instant = Instant.now()): String {
    val saved = dayActivity(resume.visit, drafts) ?: return ""
    return localSavedTime(saved, now)
}

fun Workspace.savedDetail(route: Route, record: Record, now: Instant = Instant.now()): String {
    if (!signedIn || updateRequired || (!offline && !record.flag("saved"))) return ""
    val title = route.savedTitle(record) ?: return ""
    val saved = runCatching { Instant.parse(record.str("_saved_at")) }.getOrNull() ?: return title
    return joined(title, localSavedTime(saved, now))
}

private fun Workspace.localSavedTime(saved: Instant, now: Instant): String {
    val zone =
        runCatching { ZoneId.of(profile.obj("tenant").str("time_zone")) }
            .getOrDefault(ZoneId.of("UTC"))
    val local = saved.atZone(zone)
    val date = if (local.toLocalDate() == now.atZone(zone).toLocalDate()) "" else "d MMM yyyy, "
    return DateTimeFormatter.ofPattern(date + "HH:mm z", Locale.ENGLISH).format(local)
}

private fun Route.savedTitle(row: Record): String? {
    if (id.isEmpty() || id != row.id || row.flag("pending") || row.flag("refused")) return null
    return when (page) {
        Page.JOB -> DayStrings.savedJob
        Page.UNIT -> DayStrings.savedUnit
        Page.REPORT ->
            if (context.isEmpty() || context == row.str("job_id")) ReportStrings.saved else null
        Page.VISIT,
        Page.LOG -> {
            if (context.isEmpty() || context != row.str("job_id")) return null
            if (page == Page.VISIT) DayStrings.savedVisit else DayStrings.savedLog
        }
        else -> null
    }
}

// A different request succeeding does not refresh the record on screen.
fun Route.markSaved(row: Record): Record {
    if (row.flag("saved") || savedTitle(row) == null) return row
    return row.adding(obj("saved" to true))
}
