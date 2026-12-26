package com.ductdelta.mobile

import java.security.MessageDigest
import java.util.Base64
import org.json.JSONArray

// Local review markers never enter the request. Preserve a newer edit even
// when an acknowledgement arrives after sign-in or a process restart.
internal fun localStamp(data: ByteArray): String =
    Base64.getEncoder().encodeToString(MessageDigest.getInstance("SHA-256").digest(data))

fun endingDrafts(edits: Record, job: String, visit: String, closing: Boolean): Map<String, String> {
    val result = mutableMapOf<String, String>()
    for (key in edits.keys()) {
        val source = Route.fromDraft(key) ?: continue
        val form = edits.optJSONObject(key) ?: continue
        if (source.draft != key || form.keys().asSequence().any { form.opt(it) !is String })
            continue
        when (source.page) {
            Page.REPAIR -> {
                val origin = form.str("_evidence").substringBefore('\n')
                if (source.id != job || (if (origin.isEmpty()) !closing else origin != visit))
                    continue
            }
            Page.READING,
            Page.VISIT ->
                if (visit.isEmpty() || source.id != visit || source.context != job) continue
            Page.IDENTIFY ->
                if (
                    !closing ||
                        source != Route(Page.IDENTIFY, job, "", 1) ||
                        form.str("_jobSite") != job
                )
                    continue
            else -> continue
        }
        val values = JSONArray()
        for (name in form.keys().asSequence().sorted()) values.put(name).put(form.str(name))
        result[key] = localStamp(values.toString().toByteArray())
    }
    return result
}

fun endMatches(row: Record, job: Record): Boolean =
    (!row.has("end_job") || row.str("end_job") == job.id) &&
        (!row.has("end_asset") || row.str("end_asset") == job.str("asset_id"))

fun Workspace.bindEnding(row: Record, source: Route?, edits: Record): Record {
    if (row.has("error") || row.has("status")) return row
    val id = row.str("resource_id")
    val path = row.str("path")
    val ends = path == "/v1/sessions/$id/abandon"
    val session = ends || path == "/v1/sessions/$id/close"
    if (
        !session && path != "/v1/jobs/$id/close" && path != "/v1/jobs/$id/cancel" ||
            row.str("method") != "POST" ||
            !validReportSession(id)
    )
        return row
    var job = id
    if (session) {
        val known = cached("/sessions/$id").str("job_id")
        val formJob =
            when (source?.page) {
                Page.REPAIR -> source.id
                Page.VISIT -> source.context
                else -> null
            }
        if (formJob != null && known.isNotEmpty() && known != formJob)
            throw ServiceError(0, "Check the work order before ending this visit.")
        job = known.ifEmpty { formJob.orEmpty() }
    }
    if (!validReportSession(job)) return row
    val next = row.adding(obj("end_job" to job))
    if (source?.page == Page.REPAIR) next.put("end_asset", source.context)
    next.put("end_drafts", Record(endingDrafts(edits, job, if (session) id else "", !ends)))
    return next
}

// Called only for uniquely matched, verified successes. Remove the exact
// drafts in the same journal write that retires their queued change.
fun confirmedDrafts(edits: Record, sent: List<Record>, receipts: List<Record>): Record {
    var result = edits
    for (ack in receipts) {
        if (ack.int("status") !in 200..299) continue
        val row = sent.firstOrNull { it.id == ack.id } ?: continue
        val marked = row.obj("end_drafts")
        if (marked.length() == 0) continue
        val job = row.str("end_job")
        val visit = if (row.str("path").startsWith("/v1/sessions/")) row.str("resource_id") else ""
        val current = endingDrafts(result, job, visit, !row.str("path").endsWith("/abandon"))
        for (key in marked.keys()) {
            if (current[key] != marked.str(key)) continue
            if (result === edits) result = json(edits.toString())
            if (Route.fromDraft(key)?.page == Page.IDENTIFY) removeJobSite(job, result)
            else result.remove(key)
        }
    }
    return result
}
