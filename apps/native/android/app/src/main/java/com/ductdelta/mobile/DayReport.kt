package com.ductdelta.mobile

import java.time.Instant
import java.time.ZoneId
import java.time.ZoneOffset

data class DayReport(val title: String, val link: ReportLink)

fun Workspace.dayReport(list: Record, now: Instant = Instant.now()): DayReport? {
    val rows = list.rows("items")
    val user = profile.obj("user").id
    if (
        rows.isEmpty() ||
            list.flag("refused") ||
            updateRequired ||
            !validSession(origin, profile, now) ||
            chooseDayJob(rows, user, queue) != null
    )
        return null
    val zone =
        runCatching { ZoneId.of(profile.obj("tenant").str("time_zone")) }
            .getOrDefault(ZoneOffset.UTC)
    val start = now.atZone(zone).toLocalDate().atStartOfDay(zone).toInstant()
    val pending =
        queue
            .flatMap { listOf(it.str("resource_id"), it.obj("body").obj("fix_record").id) }
            .filter { it.isNotEmpty() }
            .toSet()

    // Appended pages may overlap. A newer open or reassigned row retires
    // every older closure, even if it has no report of its own.
    val groups = rows.groupBy { it.id }
    val candidates =
        groups.values
            .mapNotNull { group ->
                val row = group.maxBy { it.int("version") }
                if (
                    row.str("status") != "closed" ||
                        row.str("assigned_to") != user ||
                        row.id in pending
                )
                    return@mapNotNull null
                val date =
                    runCatching { Instant.parse(row.str("closed_at")) }.getOrNull()
                        ?: return@mapNotNull null
                if (date < start || date > now) null else date to row
            }
            .sortedWith(
                compareByDescending<Pair<Instant, Record>> { it.first }
                    .thenByDescending { it.second.id }
            )

    val dayKey = ReadFilter(dayPath).key
    for ((_, row) in candidates) {
        val version = row.int("version")
        val (current, blocked) = reportContext(row.id) ?: continue
        if (
            dayKey in blocked ||
                current.int("version") != version ||
                current.str("closed_at") != row.str("closed_at") ||
                current.flag("pending") ||
                current.obj("session").id in pending
        )
            continue
        val link = reportOptions(row.id, offline = false)?.current ?: continue
        if (
            link.id in pending ||
                !groups.getValue(row.id).all { other ->
                    other.int("version") < version ||
                        (!other.flag("pending") &&
                            !other.flag("refused") &&
                            other.str("closed_at") == row.str("closed_at") &&
                            reportHistory(other, profile)?.current == link)
                }
        )
            continue

        // Only this report can be opened here. Leave earlier reports on disk.
        if (offline || list.flag("saved") || row.flag("saved")) {
            val saved = runCatching { cached("/fix-records/" + link.id) }.getOrNull() ?: continue
            if (
                link.verified(saved, profile) == null ||
                    saved.has("current_for_job") && !saved.flag("current_for_job")
            )
                continue
        }
        val job = if (row.has("details")) row.adding(row.obj("details")) else row
        return DayReport(
            joined(job.str("external_ref").trim(), visitUnit(job.obj("asset")).title),
            link,
        )
    }
    return null
}
