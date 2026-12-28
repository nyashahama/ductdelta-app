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
        "/v1/jobs" -> Page.NEW.title
        "/v1/assets" -> SyncStrings.newUnit
        "/v1/fix-records/$id" -> SyncStrings.edits
        "/v1/jobs/$id/close",
        "/v1/sessions/$id/close" ->
            if (row.has("error")) SyncStrings.repairReport else Page.REPAIR.title
        "/v1/sites" -> NewJobStrings.newSite
        "/v1/jobs/$id/cancel" -> JobStrings.cancel
        "/v1/jobs/$id" ->
            if (body.has("asset_id")) SyncStrings.selectUnit else SyncStrings.jobChange
        "/v1/sessions/$id/abandon" -> VisitStrings.end
        "/v1/sessions/$id/conclusion" ->
            when (body.str("decision")) {
                "accept" -> VisitStrings.accept
                "reject" -> VisitStrings.requestAnother
                else -> SyncStrings.decision
            }
        else ->
            when (val kind = body.str("kind")) {
                "audio" -> voiceTitle(payload)
                "photo" ->
                    if (payload.int("for_card_seq") > 0) MediaStrings.step else MediaStrings.visit
                "reading",
                "answer",
                "skip",
                "correction",
                "feedback",
                "note" -> VisitStrings.entryTitle(kind)
                else -> SyncStrings.change
            }
    }
}

// Keep private details out of the change label, which is also read aloud
// in discard prompts. Step reasons are codes. A technician's explanation
// for rejecting a cause is always free text, even when it resembles a code.
fun queuedReason(row: Record, reason: String): String {
    val body = row.obj("body")
    if (
        row.str("path") == "/v1/sessions/" + row.str("resource_id") + "/events" &&
            body.str("kind") in listOf("skip", "feedback")
    )
        return VisitStrings.reason(body.obj("payload").str("reason"))
    return endRequest(row)?.reason ?: reason
}

fun queuedDetails(row: Record, specs: Map<String, UnitSpec>): String {
    val body = row.obj("body")
    if (row.str("path") == "/v1/sessions/" + row.str("resource_id") + "/events") {
        val entry = VisitLogEntry(body, specs)
        return listOf(entry.text, entry.note).filter { it.isNotBlank() }.joinToString("\n")
    }
    val contents = body.adding(body.obj("fix_record"))
    return listOf(
            "name",
            "manufacturer_text",
            "model_text",
            "reported_fault",
            "text",
            "reason",
            "choice",
            "symptom",
            "root_cause",
            "action",
            "notes",
        )
        .map { contents.str(it) }
        .filter { it.isNotBlank() }
        .joinToString("\n")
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
            joined(
                    singleLine(unit.str("site_name")),
                    if (serial.isEmpty()) "" else UnitStrings.shortSerial(serial),
                )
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

private fun saveClock(zone: ZoneId) =
    DateTimeFormatter.ofPattern("d MMM yyyy · HH:mm:ss z", Locale.US).withZone(zone)

data class UpdateWork(val pending: Int, val drafts: Int, val latest: Instant?) {
    val description: String
        get() {
            if (pending == 0 && drafts == 0) return SyncStrings.empty
            val changes = SyncStrings.changes(pending)
            val edits = SyncStrings.savedDrafts(drafts)
            return SyncStrings.summary(changes, edits)
        }

    fun savedAt(zone: ZoneId) = latest?.let { saveClock(zone).format(it) }.orEmpty()
}

// Do not present an in-memory count as proof of what survived on disk.
fun verifiedUpdateWork(state: Record, queue: List<Record>, drafts: Record): UpdateWork? {
    if (state.length() == 0 && queue.isEmpty() && drafts.length() == 0)
        return UpdateWork(0, 0, null)
    val rows = state.rows("queue")
    val edits = state.optJSONObject("drafts") ?: return null
    val keys = edits.keys().asSequence().toSet()
    if (
        state.optJSONArray("queue")?.length() != rows.size ||
            rows.map { it.id } != queue.map { it.id } ||
            keys != drafts.keys().asSequence().toSet() ||
            keys.any { edits.optJSONObject(it) == null }
    )
        return null
    val times =
        rows.mapNotNull(::saveTime) +
            keys.mapNotNull { key ->
                runCatching { Instant.parse(edits.obj(key).str("_saved_at")) }.getOrNull()
            }
    return UpdateWork(rows.size, keys.size, times.maxOrNull())
}

fun Workspace.queueLabels(zone: ZoneId): Map<String, QueueLabel> {
    val matches = queuedAssignments()
    val clock = saveClock(zone)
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
            val stamp = saveTime(row)?.let { CommonStrings.savedAt(clock.format(it)) }.orEmpty()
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
            val position = if (ties.size > 1) CommonStrings.position(index + 1, ties.size) else ""
            labels[id] = line.copy(saved = joined(line.saved, position))
        }
    }
    return labels
}
