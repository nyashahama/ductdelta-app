package com.ductdelta.mobile

import java.io.IOException
import org.json.JSONArray

fun diagnosisRequest(
    job: String,
    unit: String,
    issue: String,
    photos: List<String>,
    previous: Record,
    audio: String = "",
): Record {
    if (
        previous.id.isNotEmpty() &&
            previous.str("job_id") == job &&
            previous.str("expected_asset_id") == unit &&
            previous.str("symptom") == issue &&
            previous.strings("photo_keys") == photos &&
            previous.str("audio_key") == audio
    )
        return previous
    return obj(
        "id" to uuid7(),
        "job_id" to job,
        "expected_asset_id" to unit,
        "symptom" to issue,
        "source" to if (audio.isBlank()) "typed" else "voice",
        "audio_key" to audio.ifBlank { null },
        "photo_keys" to JSONArray(photos),
    )
}

private fun currentDiagnosis(visit: Record, job: String, unit: String): Boolean {
    val equipment = visit.obj("equipment_at_start").id
    return visit.id.isNotBlank() &&
        visit.str("job_id") == job &&
        visit.str("status") in listOf("active", "concluded") &&
        (equipment.isEmpty() || equipment == unit)
}

// A new start returns its symptom. Replays and recovered job headers omit it.
private fun matchesStartIssue(result: Record, sent: Record, user: String): Boolean {
    if (!result.has("event")) return true
    val issue = result.obj("event")
    val payload = issue.obj("payload")
    val source = if (payload.has("source")) payload.str("source") else "typed"
    return result.obj("session").id == sent.id &&
        issue.id.isNotEmpty() &&
        issue.int("seq") == 1 &&
        (!sent.has("symptom_event_id") || sent.str("symptom_event_id") == issue.id) &&
        issue.str("actor") == "tech" &&
        issue.str("actor_user_id") == user &&
        issue.str("kind") == "symptom" &&
        payload.int("v") == 1 &&
        payload.str("text") == sent.str("symptom").trim() &&
        source == sent.str("source") &&
        payload.str("audio_key") == sent.str("audio_key") &&
        payload.strings("photo_keys") == sent.strings("photo_keys")
}

fun Workspace.checkJob(job: Record, id: String, unit: String) {
    if (
        id.isBlank() ||
            job.id != id ||
            unit.isBlank() ||
            job.str("asset_id") != unit ||
            !assignedWork(job, profile.obj("user").id)
    )
        throw ServiceError(409, "The job, assignment or unit changed. Review the work order.")
}

// Reuse the body after an uncertain response. Only the same unit and job
// can supply a recovered visit, including one opened on a second phone.
suspend fun Workspace.beginDiagnosis(body: Record): String {
    val job = body.str("job_id")
    val unit = body.str("expected_asset_id")
    val path = "/jobs/$job"
    checkJob(cached(path), job, unit)
    val changed = ServiceError(409, "Review the current visit on the work order.")
    if (body.id.isBlank()) throw changed
    var recovered: Record? = null
    val result =
        try {
            request("/sessions", "POST", body)
        } catch (e: IOException) {
            if (e is ServiceError && e.status < 500 && e.status !in listOf(408, 409)) throw e
            val fresh = request(path)
            checkJob(fresh, job, unit)
            if (fresh.obj("session").id.isBlank()) throw e
            recovered = fresh
            obj("session" to fresh.obj("session"))
        }
    // Recheck the saved work after both network calls, before a recovery
    // read can replace a newer assignment, visit or confirmed end.
    val current = cached(path)
    val session = result.obj("session")
    checkJob(current, job, unit)
    val link = current.obj("session")
    val compatible =
        if (link.id == session.id) currentDiagnosis(link, job, unit)
        else link.str("status") !in listOf("active", "concluded")
    if (
        !currentDiagnosis(session, job, unit) ||
            !matchesStartIssue(result, body, profile.obj("user").id) ||
            current.rows("ended_diagnoses").any { it.id == session.id } ||
            !compatible
    )
        throw changed
    val previous = cached("/sessions/${session.id}")
    if (previous.length() > 0 && !currentDiagnosis(previous, job, unit)) throw changed
    if (recovered != null) {
        if (recovered.int("version") < current.int("version")) throw changed
        store(path, recovered)
    }
    if (session.id != body.id) return session.id
    val receipt = change(session.id, "/sessions", body)
    if (!validReceipt(receipt, result) || !rememberReceipt(receipt, result))
        throw ServiceError(409, "Check the current diagnosis before continuing.")
    return session.id
}

val FieldModel.issueText
    get() = field("symptom").ifBlank { record.str("reported_fault") }
val FieldModel.issueChanged
    get() =
        issuePhotos(fields).isNotEmpty() ||
            reviewingAudio(fields) ||
            field("issueAudio").isNotEmpty() ||
            field("symptom").isNotEmpty() && field("symptom") != record.str("reported_fault")
val FieldModel.manualRepair
    get() = Route(Page.REPAIR, route.id, route.context, route.version)

fun FieldModel.saveIssueFields(next: Map<String, String>) {
    if (busy) return
    try {
        workspace.saveDraft(
            route.draft,
            if (next.values.all { it.isBlank() }) null else Record(next),
        )
        fields = next
    } catch (_: Exception) {
        error = "Couldn’t save your changes. Free some space and try again."
    }
}

fun FieldModel.removeIssueAudio() =
    saveIssueFields(
        fields -
            setOf(
                "pendingAudio",
                "issueAudio",
                "_issueAudio",
                "_timeissueAudio",
                "transcript",
                "_attempt",
            )
    )

fun FieldModel.approveVoice(append: Boolean) {
    if (field("transcript").isBlank() || field("pendingAudio").isBlank()) return
    val text =
        if (append)
            listOf(issueText, field("transcript")).filter { it.isNotBlank() }.joinToString("\n")
        else field("transcript")
    saveIssueFields(
        fields - setOf("transcript", "pendingAudio") +
            mapOf("symptom" to text, "issueAudio" to field("pendingAudio"))
    )
}

fun FieldModel.transcribe(audio: ByteArray? = null) = perform {
    if (!flush()) return@perform
    if (audio != null) fields = workspace.stageMedia(route.draft, fields, audio, "issueAudio")
    if (actionWait > 0) return@perform
    transferProgress = "Transcribing recording"
    try {
        workspace.transcribeIssue(route)
    } catch (refusal: ServiceError) {
        if (refusal.status != 409) throw refusal
        transferProgress = ""
        load()
        if (results.id.isEmpty()) throw refusal
        notice =
            "A diagnosis started while you were recording. The recording wasn’t added. Review the typed issue and any photos."
    } finally {
        if (workspace.signedIn) fields = workspace.issueFields(route)
    }
}

fun FieldModel.startDiagnosis() = perform {
    if (!flush() || actionWait > 0) return@perform
    val attempt =
        try {
            workspace.sendIssue(route, issueText) { transferProgress = it }
        } finally {
            if (workspace.signedIn) fields = workspace.issueFields(route)
        }
    if (attempt.received != attempt.id) {
        record = workspace.get(route.path)
        loadComparison(attempt.received)
    } else finishStart(attempt.received)
}

fun FieldModel.closeWithoutDiagnosis() = perform {
    if (!flush()) return@perform
    val next = manualRepair
    val report = json(workspace.drafts.obj(next.draft).toString())
    val count = repairCount(record)
    if (
        field("symptom").isNotEmpty() &&
            workspace.earlierRepair(next) == null &&
            !earlierReport(report, record) &&
            count != null &&
            runCatching { workspace.closeEvidence(next, record).visit.length() == 0 }
                .getOrDefault(false)
    ) {
        report.put("symptom", field("symptom")).put("_fixCount", count.toString())
        workspace.saveDraft(next.draft, report)
    }
    open(next)
}

suspend fun FieldModel.loadComparison(id: String) {
    workspace.checkJob(record, route.id, route.context)
    if (record.obj("session").id != id)
        throw ServiceError(409, "Review the current visit on the work order.")
    val visit = workspace.get("/sessions/$id")
    val current = workspace.cached(route.path)
    workspace.checkJob(current, route.id, route.context)
    if (visit.id != id || !visitWritable(current, visit, user.id, workspace.queue))
        throw ServiceError(409, "This diagnosis is no longer active. Review the work order.")
    results = visit
}

fun FieldModel.addToCurrent() = perform {
    if (!flush()) return@perform
    val id = results.id
    val job = workspace.request(route.path)
    workspace.checkJob(job, route.id, route.context)
    val visit = workspace.request("/sessions/$id")
    if (
        visit.id != id ||
            !visitWritable(job, visit, user.id, workspace.queue) ||
            job.obj("session").str("status") != "active"
    ) {
        results = obj()
        throw ServiceError(409, "The diagnosis changed. Review the work order.")
    }
    val rows = workspace.addObservations(route, visit, issueText)
    if (rows.isEmpty()) finishStart(id)
    else {
        clearForm()
        finishSave(rows, Route(Page.VISIT, id, route.id))
    }
}

suspend fun FieldModel.finishStart(id: String) {
    workspace.saveDraft(route.draft, null)
    clearForm()
    open(Route(Page.VISIT, id, route.id), true)
}
