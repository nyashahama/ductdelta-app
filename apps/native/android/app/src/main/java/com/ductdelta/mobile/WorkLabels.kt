package com.ductdelta.mobile

import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale

data class WorkLabel(val detail: String, val picker: String, val expanded: Boolean = false)

private class WorkRow(job: Record, search: Boolean) {
    private val asset = job.obj("asset")
    private val unit = visitUnit(asset)
    val id = job.id
    private val status = job.str("status")
    private val completed =
        search && status in listOf("closed", "cancelled") && job.str("closed_at").isNotEmpty()
    val date = job.str(if (completed) "closed_at" else "opened_at")
    val action =
        if (!completed) JobStrings.opened
        else if (status == "closed") JobStrings.closed else LeadStrings.cancelled
    private val reference = singleLine(job.str("external_ref"))
    val title = singleLine(unit.title)
    val short = joined(reference, title)
    val equipmentKey =
        joined(
            title,
            singleLine(asset.str("site_address")),
            if (unit.title == unit.equipment) "" else singleLine(unit.equipment),
            if (unit.serial.isEmpty()) "" else UnitStrings.shortSerial(singleLine(unit.serial)),
        )
    val full = joined(reference, equipmentKey)
}

// Pass one visible group (one local completion date in History) after withJobSite.
// Compare wall times for display, then actual instants to order a repeated hour.
fun workLabels(jobs: List<Record>, zone: ZoneId, search: Boolean = false): Map<String, WorkLabel> {
    data class Time(val row: WorkRow, val instant: Instant?, val stamp: String)
    val labels = mutableMapOf<String, WorkLabel>()
    val clock = DateTimeFormatter.ofPattern("d MMM yyyy, HH:mm:ss", Locale.ENGLISH).withZone(zone)
    val rows = jobs.map { WorkRow(it, search) }
    // Distinct order numbers do not help a technician tell similar units apart.
    val titles = rows.groupingBy { it.title.lowercase() }.eachCount()
    for (group in rows.groupBy { it.equipmentKey.lowercase() }.values) {
        if (!search && group.size == 1) {
            val row = group.single()
            labels[row.id] =
                if (titles[row.title.lowercase()] == 1) WorkLabel("", row.short)
                else WorkLabel("", row.full, expanded = true)
            continue
        }
        val times =
            group.map { row ->
                val instant = runCatching { Instant.parse(row.date) }.getOrNull()
                Time(row, instant, instant?.let(clock::format).orEmpty())
            }
        val minutes = times.groupingBy { it.stamp.dropLast(3) }.eachCount()
        for ((second, ties) in times.groupBy { it.stamp }) {
            val minute = second.dropLast(3)
            val stamp = if (minutes[minute] == 1) minute else second
            val sorted = ties.sortedWith(compareBy({ it.instant }, { it.row.id }))
            for ((index, item) in sorted.withIndex()) {
                val number =
                    if (sorted.size > 1) CommonStrings.position(index + 1, sorted.size) else ""
                val detail =
                    if (stamp.isEmpty()) {
                        if (number.isEmpty()) "" else JobStrings.visit(number)
                    } else joined(item.row.action + " " + stamp, number)
                labels[item.row.id] = WorkLabel(detail, joined(item.row.full, detail), expanded = true)
            }
        }
    }
    return labels
}

fun visitDates(jobs: List<Record>, zone: ZoneId): Map<String, String> =
    workLabels(jobs, zone, search = true).mapValues { it.value.detail }

// The active visit already displays the address in its footer.
fun dayContext(
    job: Record,
    label: WorkLabel?,
    includeAddress: Boolean = true,
    spoken: Boolean = false,
): String {
    val asset = job.obj("asset")
    val unit = visitUnit(asset)
    val address = if (includeAddress) singleLine(asset.str("site_address")) else ""
    if (label?.expanded != true) return (if (spoken) unit.spoken else unit.caption).ifEmpty { address }
    if (spoken) return joined(address, unit.spoken, label.detail)
    return joined(
        address,
        if (unit.title == unit.equipment) "" else singleLine(unit.equipment),
        if (unit.serial.isEmpty()) "" else UnitStrings.shortSerial(singleLine(unit.serial)),
        label.detail,
    )
}
