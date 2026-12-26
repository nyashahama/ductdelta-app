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
    val zone =
        runCatching { ZoneId.of(profile.obj("tenant").str("time_zone")) }
            .getOrDefault(ZoneId.of("UTC"))
    val local = saved.atZone(zone)
    val date = if (local.toLocalDate() == now.atZone(zone).toLocalDate()) "" else "d MMM yyyy, "
    return DateTimeFormatter.ofPattern(date + "HH:mm z", Locale.ENGLISH).format(local)
}
