package com.ductdelta.mobile

import java.time.Instant
import java.time.format.DateTimeFormatterBuilder

private val draftTime = DateTimeFormatterBuilder().appendInstant(3).toFormatter()

// Only the local draft carries a save time. A repeated keypress can leave
// the displayed digits unchanged, including the precision of a partial entry.
fun draftForSave(
    name: String,
    fields: Record?,
    drafts: Record,
    now: Instant = Instant.now(),
): Record? {
    if (fields == null) return null
    val route = Route.fromDraft(name) ?: return fields
    if (
        route.page != Page.READING ||
            route.draft != name ||
            route.id.isBlank() ||
            route.context.isBlank() ||
            route.version <= 0
    )
        return fields
    val reading = fields.str("reading").trim()
    if (reading.isEmpty()) return null
    val previous = drafts.obj(name)
    val stamp =
        if (
            reading == previous.str("reading").trim() &&
                fields.str("unit").trim() == previous.str("unit").trim()
        ) {
            previous.opt("_saved_at")
        } else draftTime.format(now)
    return json(fields.toString()).put("_saved_at", stamp)
}

// A reading and a skip both answer a single card. A note, photo or
// correction can refer to that card without submitting its meter entry.
private fun meterCard(row: Record): Int? {
    val id = row.str("resource_id")
    val body = row.obj("body")
    val payload = body.obj("payload")
    if (
        id.isBlank() ||
            row.str("method") != "POST" ||
            row.str("path") != "/v1/sessions/$id/events" ||
            body.str("kind") !in listOf("reading", "skip") ||
            payload.int("v") != 1
    )
        return null
    return payload.int("for_card_seq").takeIf { it > 0 }
}

// Move the exact text and save time into the local journal row. wireMutation
// omits these fields. While queued or refused the work is counted only once.
fun queueReadingDraft(row: Record, source: Route?, fields: Record?, edits: Record): Record {
    if (source == null || source.page !in listOf(Page.VISIT, Page.READING)) return row
    val card = meterCard(row)
    if (
        source.page == Page.READING &&
            (source.id != row.str("resource_id") || source.version != card)
    )
        throw ServiceError(0, CommonStrings.checkChanged)
    if (card == null || source.id != row.str("resource_id") || source.context.isBlank()) return row
    val key = Route(Page.READING, source.id, source.context, card).draft
    if (source.page == Page.READING && fields != null)
        edits.put(key, draftForSave(key, fields, edits))
    val pending = row.adding(obj("reading_key" to key))
    if (edits.obj(key).str("reading").isNotBlank()) pending.put("reading_draft", edits.remove(key))
    return pending
}

// A new edit, clear or submission supersedes the old recovery copy even
// if that newer entry subsequently disappears from the drafts or cache.
fun latestReadingDrafts(queue: List<Record>, editing: String = ""): List<Record> {
    val newer = mutableSetOf(editing)
    return queue
        .asReversed()
        .map { row ->
            val key = row.str("reading_key")
            if (key.isNotEmpty() && !newer.add(key) && row.has("reading_draft"))
                json(row.toString()).apply { remove("reading_draft") }
            else row
        }
        .asReversed()
}

private fun submittedReading(row: Record): Route? {
    val key = row.str("reading_key")
    return Route.fromDraft(key)?.takeIf {
        it.page == Page.READING &&
            it.draft == key &&
            it.context.isNotBlank() &&
            it.id == row.str("resource_id") &&
            it.version == meterCard(row)
    }
}

// validReceipt checks the request, event and card. The recovery copy also
// binds the parent job, even after the visit cache has been cleared.
fun confirmsReadingDraft(row: Record, body: Record): Boolean {
    if (!row.has("reading_key")) return true
    val target = submittedReading(row) ?: return false
    val event = body.obj("event")
    val received = event.obj("payload")
    val sent = row.obj("body").obj("payload")
    if (
        target.context != body.obj("session").str("job_id") ||
            event.int("seq") <= target.version ||
            received.int("v") != 1
    )
        return false
    if (event.str("kind") == "skip")
        return sent.str("reason") == received.str("reason") &&
            sent.str("note") == received.str("note")
    val original = sent.obj("quantity")
    val quantity = received.obj("quantity")
    val value = original.opt("value") as? Number ?: return false
    return original.str("unit") == quantity.str("unit") &&
        value.toDouble() == (quantity.opt("value") as? Number)?.toDouble() &&
        sent.flag("confirmed_out_of_range") == received.flag("confirmed_out_of_range")
}

// Discard operates on one visit. A saved answer from another phone
// is a comparison for this draft, never a receipt for it.
fun Workspace.restoringReadings(removed: List<Record>, edits: Record): Record {
    val row = removed.firstOrNull { it.has("reading_draft") } ?: return edits
    val visit = cached("/sessions/" + row.str("resource_id"))
    val events = visit.rows("events")
    val handled = mutableSetOf<Int>()
    for (change in removed.asReversed()) {
        val card = meterCard(change) ?: continue
        if (!handled.add(card)) continue
        val target = submittedReading(change) ?: continue
        if (edits.has(target.draft) || change.obj("reading_draft").str("reading").isBlank()) continue
        // A refresh can prove the write after a response was lost.
        val id = change.obj("body").id
        val event = events.firstOrNull { it.id == id && !it.flag("pending") }
        if (event != null) {
            val receipt = obj("session" to visit, "event" to event)
            if (validReceipt(change, receipt, profile.obj("user").id) && confirmsReadingDraft(change, receipt))
                continue
        }
        edits.put(target.draft, change.obj("reading_draft"))
    }
    return edits
}
