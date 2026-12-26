package com.ductdelta.mobile

import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale
import java.util.UUID

data class QueueLabel(val title: String, val assignment: String, val saved: String) {
    val summary
        get() = listOf(title, assignment, saved).filter { it.isNotEmpty() }.joinToString("\n")
}

fun changeTitle(row: Record): String {
    val id = row.str("resource_id")
    val body = row.obj("body")
    val payload = body.obj("payload")
    return when (row.str("path")) {
        "/v1/jobs" -> "New job"
        "/v1/assets" -> "New unit"
        "/v1/fix-records/$id" -> "Report edits"
        "/v1/jobs/$id/close",
        "/v1/sessions/$id/close" ->
            if (row.has("error")) "Unsent repair report" else "Repair report"
        "/v1/sites" -> "New site"
        "/v1/jobs/$id/cancel" -> "Cancel job"
        "/v1/jobs/$id" -> if (body.has("asset_id")) "Unit selection" else "Job change"
        "/v1/sessions/$id/abandon" -> "End diagnosis"
        "/v1/sessions/$id/conclusion" -> "Diagnosis decision"
        else ->
            when (val kind = body.str("kind")) {
                "audio" -> voiceTitle(payload)
                "photo" -> if (payload.int("for_card_seq") > 0) "Step photo" else "Visit photo"
                "reading",
                "answer",
                "skip",
                "correction",
                "feedback",
                "note" -> kind.words()
                else -> "Unsent change"
            }
    }
}

// Match before checking ownership. Two assignments claiming the same
// visit are ambiguous even if only one of them is still assigned to me.
fun FieldDirectory.queueAssignments(ids: Set<String>, profile: Record): Map<String, String> {
    val grouped =
        items.entries
            .filter { it.key.startsWith("/jobs/") && it.value.obj("session").id in ids }
            .groupBy { it.value.obj("session").id }
    val result = mutableMapOf<String, String>()
    val owner = profile.obj("user").id
    val tenant = profile.obj("tenant").id
    for ((id, group) in grouped) {
        val key = group.singleOrNull()?.key ?: continue
        val job = runCatching { checkedJob(current(key)) }.getOrNull() ?: continue
        val session = job.obj("session")
        if (
            key != "/jobs/" + job.id ||
                job.str("assigned_to") != owner ||
                job.str("status") != "in_progress" ||
                job.flag("refused") ||
                session.id != id ||
                session.str("status") !in listOf("active", "concluded")
        )
            continue
        val unit = job.obj("asset")
        val original = session.obj("equipment_at_start")
        if (
            !validEditID(unit.id) ||
                unit.id != job.str("asset_id") ||
                (original.length() != 0 && original.id != unit.id) ||
                unit.flag("refused") ||
                session.flag("refused") ||
                listOf(job, unit, session).any {
                    it.has("tenant_id") && it.str("tenant_id") != tenant
                }
        )
            continue
        val serial = singleLine(unit.str("serial"))
        result[id] =
            joined(singleLine(unit.str("site_name")), if (serial.isEmpty()) "" else "S/N $serial")
                .ifEmpty { singleLine(job.str("external_ref")) }
    }
    return result
}

private fun saveTime(row: Record): Instant? {
    val text = row.str("queued_at").ifEmpty { row.obj("body").str("client_created_at") }
    if (text.isNotEmpty()) return runCatching { Instant.parse(text) }.getOrNull()
    // Native UUIDv7 request identifiers carry the creation time.
    val uuid = runCatching { UUID.fromString(row.id) }.getOrNull() ?: return null
    if (uuid.toString() != row.id.lowercase() || uuid.version() != 7 || uuid.variant() != 2)
        return null
    return Instant.ofEpochMilli(uuid.mostSignificantBits ushr 16)
}

fun Workspace.queueLabels(zone: ZoneId): Map<String, QueueLabel> {
    val matches = queuedAssignments()
    val clock = DateTimeFormatter.ofPattern("d MMM yyyy · HH:mm:ss z", Locale.US).withZone(zone)
    val rows =
        queue.map { row ->
            val id = row.str("resource_id")
            val path = row.str("path")
            val place =
                when {
                    path.startsWith("/v1/sessions/$id/") &&
                        row.int("status") !in listOf(403, 404, 410) -> matches[id].orEmpty()
                    path == "/v1/jobs" && row.obj("body").id == id ->
                        singleLine(row.obj("site_preview").str("name"))
                    else -> ""
                }
            val stamp = saveTime(row)?.let { "Saved " + clock.format(it) }.orEmpty()
            val status =
                when {
                    row.has("error") -> "attention"
                    row.flag("awaiting_confirmation") -> "sent"
                    else -> "waiting"
                }
            Triple(row.id, QueueLabel(changeTitle(row), place, stamp), status)
        }
    val labels = mutableMapOf<String, QueueLabel>()
    // Use the journal's order before the UI moves a selected item first.
    for (ties in rows.groupBy { it.second to it.third }.values) {
        for ((index, entry) in ties.withIndex()) {
            val (id, line) = entry
            val position = if (ties.size > 1) (index + 1).toString() + " of " + ties.size else ""
            labels[id] = line.copy(saved = joined(line.saved, position))
        }
    }
    return labels
}
