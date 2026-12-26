package com.ductdelta.mobile

import java.time.Instant
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive

data class StartedIssue(val id: String, val received: String)

val photoSlots = (0 until 10).map { "issuePhoto$it" }

fun issuePhotos(fields: Map<String, String>) =
    photoSlots.filter { !fields[it].isNullOrBlank() || !fields["_$it"].isNullOrBlank() }

fun reviewingAudio(fields: Map<String, String>) =
    fields["issueAudio"].isNullOrEmpty() &&
        (!fields["pendingAudio"].isNullOrEmpty() || !fields["_issueAudio"].isNullOrEmpty())

// Keep each capture, key and upload time together when removing a photo.
fun removingPhoto(fields: Map<String, String>, slot: String): Map<String, String> {
    val keep = issuePhotos(fields) - slot
    val next = fields.toMutableMap()
    photoSlots.forEachIndexed { index, destination ->
        for (prefix in listOf("", "_", "_time")) {
            val value = keep.getOrNull(index)?.let { fields[prefix + it] }
            if (value == null) next.remove(prefix + destination)
            else next[prefix + destination] = value
        }
    }
    return next
}

fun Workspace.issueFields(route: Route): Map<String, String> {
    val draft = drafts.obj(route.draft)
    return draft.keys().asSequence().associateWith { draft.str(it) }
}

fun Workspace.stageIssuePhoto(
    route: Route,
    fields: Map<String, String>,
    data: ByteArray,
): Map<String, String> {
    val used = issuePhotos(fields)
    val slot = photoSlots.firstOrNull { it !in used }
    if (route.page != Page.START || slot == null)
        throw ServiceError(0, "Review your photos. You can attach up to 10.")
    return stageMedia(route.draft, fields, data, slot)
}

private suspend fun Workspace.issueUpload(
    route: Route,
    slot: String,
    name: String,
    renew: Boolean,
): String {
    val fields = issueFields(route)
    val file = fields["_$slot"].orEmpty()
    val saved = fields[name].orEmpty()
    val now = Instant.now().epochSecond
    if (!renew && saved.isNotEmpty()) {
        val stamp = fields["_time$slot"]?.toLongOrNull()
        if (stamp == null || stamp in 0..now && now - stamp < 86400L) return saved
    }
    val bytes =
        stagedMedia(file)
            ?: throw ServiceError(0, "Attachment unavailable. Remove it or capture it again.")
    val key = upload(bytes, if (slot == "issueAudio") "audio" else "photo")
    currentCoroutineContext().ensureActive()
    val current = issueFields(route)
    if (current["_$slot"] != file) throw CancellationException()
    saveDraft(route.draft, Record(current + mapOf(name to key, "_time$slot" to now.toString())))
    return key
}

suspend fun Workspace.transcribeIssue(route: Route) {
    checkJob(cached(route.path), route.id, route.context)
    for (renew in listOf(false, true)) {
        val key = issueUpload(route, "issueAudio", "pendingAudio", renew)
        try {
            val result =
                request(
                    route.path + "/symptom-transcript",
                    "POST",
                    obj("audio_key" to key, "expected_asset_id" to route.context),
                )
            currentCoroutineContext().ensureActive()
            val current = issueFields(route)
            if (current["pendingAudio"] != key) throw CancellationException()
            val text = result.str("text").trim()
            if (text.isEmpty())
                throw ServiceError(0, "No words transcribed. Try again or type the symptom.")
            saveDraft(route.draft, Record(current + ("transcript" to text)))
            return
        } catch (e: ServiceError) {
            if (renew || e.status != 404 || e.code != "upload_not_found") throw e
        }
    }
}

suspend fun Workspace.sendIssue(
    route: Route,
    issue: String,
    progress: (String) -> Unit,
): StartedIssue {
    if (issue.isBlank() || issue.codePointCount(0, issue.length) > 4000)
        throw ServiceError(0, "Enter a symptom of up to 4,000 characters.")
    checkJob(cached(route.path), route.id, route.context)
    val fields = issueFields(route)
    if (reviewingAudio(fields)) throw ServiceError(0, "Review or discard the recording first.")
    val slots = issuePhotos(fields)
    for (renew in listOf(false, true)) {
        val keys = mutableListOf<String>()
        var audio = ""
        if (!fields["issueAudio"].isNullOrEmpty()) {
            progress("Preparing recording")
            audio = issueUpload(route, "issueAudio", "issueAudio", renew)
        }
        slots.forEachIndexed { index, slot ->
            progress("Sending photo " + (index + 1) + " of " + slots.size)
            keys.add(issueUpload(route, slot, slot, renew))
        }
        currentCoroutineContext().ensureActive()
        progress("")
        val current = issueFields(route)
        val previous = runCatching { json(current["_attempt"].orEmpty()) }.getOrDefault(obj())
        val body = diagnosisRequest(route.id, route.context, issue, keys, previous, audio)
        saveDraft(route.draft, Record(current + ("_attempt" to body.toString())))
        try {
            return StartedIssue(body.id, beginDiagnosis(body))
        } catch (e: ServiceError) {
            if (
                renew ||
                    e.status != 404 ||
                    e.code != "upload_not_found" ||
                    keys.isEmpty() && audio.isEmpty()
            )
                throw e
        }
    }
    throw ServiceError(0, "Check these attachments and try again.")
}

fun Workspace.addObservations(route: Route, visit: Record, issue: String): List<Record> {
    val fields = issueFields(route)
    if (
        visit.str("job_id") != route.id ||
            visit.str("status") != "active" ||
            visit.id.isEmpty() ||
            reviewingAudio(fields) ||
            issue.codePointCount(0, issue.length) > 4000
    )
        throw ServiceError(0, "Review the visit and the unsent issue before continuing.")
    val events = visit.rows("events")
    val symptom = events.firstOrNull { it.str("kind") == "symptom" }?.obj("payload") ?: obj()
    val known =
        (symptom.strings("photo_keys") + events.map { it.obj("payload").str("key") }).toMutableSet()
    val rows = mutableListOf<Record>()
    val files = mutableMapOf<String, String>()
    if (
        issue.isNotEmpty() &&
            issue != symptom.str("text").trim() &&
            events.none {
                it.str("kind") == "note" && it.obj("payload").str("text").trim() == issue
            }
    )
        rows.add(event(visit.id, "note", obj("text" to issue)))
    for (slot in issuePhotos(fields)) {
        val key = fields[slot].orEmpty()
        if (key.isNotEmpty() && !known.add(key)) continue
        val row = event(visit.id, "photo", obj("key" to key.ifBlank { null }))
        val file = fields["_$slot"]
        if (!file.isNullOrBlank()) {
            files[row.id] = file
            row.put("blob", "photo")
        }
        rows.add(row)
    }
    if (rows.isNotEmpty()) enqueuePhotos(rows, files, route.draft)
    return rows
}
