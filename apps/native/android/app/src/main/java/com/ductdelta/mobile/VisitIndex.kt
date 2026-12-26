package com.ductdelta.mobile

import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale

data class VisitLogLink(val id: String, val job: String, val detail: String)

data class VisitIndex(val latest: VisitLogLink?, val earlier: List<VisitLogLink>)

// Use the company calendar for display, real instants for ordering. Include
// seconds and then an ordinal only when two local times would look identical.
fun visitIndex(job: String, entries: List<Record>, session: Record, zone: ZoneId): VisitIndex {
    if (!validEditID(job)) return VisitIndex(null, emptyList())
    val current = if (session.str("job_id") == job && validEditID(session.id)) session.id else ""
    val ended = current.isNotEmpty() && session.str("status") == "abandoned"
    val rows =
        entries
            .filter { validEditID(it.id) && it.str("job_id") == job && (it.id != current || ended) }
            .distinctBy { it.id }
            .toMutableList()
    if (ended && rows.none { it.id == current }) rows.add(session)
    if (rows.isEmpty()) return VisitIndex(null, emptyList())
    val clock = DateTimeFormatter.ofPattern("d MMM yyyy · HH:mm:ss", Locale.ENGLISH).withZone(zone)
    data class Timed(val row: Record, val time: Instant, val stamp: String) {
        val minute = stamp.dropLast(3)
    }
    val ordered =
        rows
            .map { row ->
                val time = reportTime(row.str("ended_at"))
                Timed(row, time ?: Instant.MIN, time?.let { clock.format(it) }.orEmpty())
            }
            .sortedWith(compareBy({ it.time }, { it.row.id }))
    val minutes = ordered.groupingBy { it.minute }.eachCount()
    val seconds = ordered.groupingBy { it.stamp }.eachCount()
    val counts = mutableMapOf<String, Int>()
    val links =
        ordered.map { item ->
            val id = item.row.id
            val reason = endReason(item.row.str("reason")).ifEmpty { "Diagnosis ended" }
            val steps =
                if (id == current && session.opt("step_count") is Number) session.int("step_count")
                else -1
            val detail =
                when {
                    steps == 1 -> "1 step"
                    steps >= 0 -> "$steps steps"
                    else -> ""
                }
            val date = if (minutes[item.minute] == 1) item.minute else item.stamp
            val next = counts.getOrDefault(item.stamp, 0) + 1
            counts[item.stamp] = next
            val count = seconds[item.stamp] ?: 1
            val order = if (count > 1) "$next of $count" else ""
            VisitLogLink(id, job, joined(reason, detail, date, order))
        }
    return VisitIndex(links.find { it.id == current }, links.filter { it.id != current }.reversed())
}
