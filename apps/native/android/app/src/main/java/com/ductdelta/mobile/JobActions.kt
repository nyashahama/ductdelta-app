package com.ductdelta.mobile

import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale
import java.util.UUID
import kotlinx.coroutines.CancellationException

// Retain the values reviewed in the sheet, never a live reference to the job.
data class JobActions(
    val id: String,
    val version: Int,
    val context: String,
    val status: String,
    val refusalID: String,
    val reviewLabel: String,
    val canCancel: Boolean,
    internal val account: String,
    internal val creation: String,
    internal val unit: String,
    internal val generation: Long,
) {
    val local
        get() = creation.isNotEmpty()
}

fun jobStatus(job: Record, offline: Boolean): String {
    if (job.str("cancel_refusal").isNotEmpty()) return "Cancellation needs review"
    if (job.flag("refused")) return "Needs attention"
    if (job.flag("pending")) {
        val operation =
            if (job.flag("cancelling")) "Cancelling"
            else job.str("pending_operation").ifEmpty { "Saving changes" }
        return if (offline) "$operation · Waiting to send" else operation
    }
    return job.str("status").words()
}

// The original POST's UUIDv7 records the local creation time. The job ID
// itself may have been reserved much earlier when the draft was started.
private fun openingTime(job: Record): Instant? {
    runCatching { Instant.parse(job.str("opened_at")) }
        .getOrNull()
        ?.let {
            return it
        }
    val id = runCatching { UUID.fromString(job.str("pending_creation")) }.getOrNull() ?: return null
    return if (id.version() == 7) Instant.ofEpochMilli(id.mostSignificantBits ushr 16) else null
}

private fun emptyJobHistory(row: Record): Boolean =
    listOf("session", "closed_at", "fix_record_id").all { row.isNull(it) } &&
        listOf("ended_diagnoses", "fix_record_ids").all {
            row.isNull(it) || row.optJSONArray(it)?.length() == 0
        }

private fun Workspace.actionContext(job: Record): String {
    val reference = singleLine(job.str("external_ref"))
    val asset = withJobSite(job).obj("asset")
    val place = singleLine(asset.str("site_name")).ifEmpty { singleLine(asset.str("site_address")) }
    val issue = singleLine(job.str("reported_fault"))
    val lines = mutableListOf<String>()
    if (reference.isNotEmpty()) lines.add("Work order $reference")
    lines.add(place.ifEmpty { issue }.ifEmpty { "New job" })
    val time = openingTime(job)
    if (time != null) {
        val zone =
            runCatching { ZoneId.of(profile.obj("tenant").str("time_zone")) }
                .getOrDefault(ZoneId.of("UTC"))
        val formatter =
            DateTimeFormatter.ofPattern("d MMM yyyy, HH:mm:ss", Locale.ENGLISH).withZone(zone)
        lines.add("Opened " + formatter.format(time))
    } else lines.add("Opening time unavailable")
    return lines.joinToString("\n")
}

// Check the complete saved job as well as the screen. A denied session
// or report may have been removed from the display copy.
private fun Workspace.canCancelServerJob(job: Record): Boolean {
    val id = job.id
    val user = profile.obj("user")
    val tenant = profile.obj("tenant").id
    if (
        !validReportSession(id) ||
            id == "00000000-0000-0000-0000-000000000000" ||
            job.int("version") <= 0
    )
        return false
    val (saved, blocked) = reportContext(id) ?: return false
    if (
        saved.id != id ||
            "/jobs/$id" in blocked ||
            saved.int("version") != job.int("version") ||
            listOf("asset_id", "external_ref", "reported_fault", "opened_at").any {
                saved.str(it) != job.str(it)
            }
    )
        return false
    if (
        listOf(job, saved).any { row ->
            row.str("assigned_to") != user.id ||
                row.str("status") != "open" ||
                row.str("pending_creation").isNotEmpty() ||
                row.flag("pending") ||
                row.flag("refused") ||
                row.flag("cancelling") ||
                !emptyJobHistory(row) ||
                row.obj("asset").length() > 0 && row.obj("asset").id != row.str("asset_id") ||
                row.has("tenant_id") && row.str("tenant_id") != tenant
        }
    )
        return false
    return queue.none { row ->
        val path = row.str("path")
        val body = row.obj("body")
        row.str("resource_id") == id ||
            body.str("job_id") == id ||
            path == "/v1/jobs" && body.id == id ||
            path == "/v1/jobs/$id" ||
            path.startsWith("/v1/jobs/$id/")
    }
}

fun Workspace.jobActions(job: Record): JobActions {
    val creation = job.str("pending_creation")
    val refusal = queue.firstOrNull { refusedCancellation(it, job.id) }
    val changed = refusal?.int("status") in listOf(409, 412)
    val label =
        if (changed) "Job changed. Review the refused cancellation"
        else "Review the refused cancellation"
    val tenant = profile.obj("tenant").id
    val allowed =
        signedIn &&
            !updateRequired &&
            validSession(origin, profile) &&
            refusal == null &&
            listOf(profile, profile.obj("user"), job).all {
                !it.has("tenant_id") || it.str("tenant_id") == tenant
            } &&
            (if (creation.isEmpty()) canCancelServerJob(job) else canCancelNewJob(job))
    return JobActions(
        job.id,
        job.int("version"),
        actionContext(job),
        jobStatus(jobView(job, queue), offline),
        refusal?.id.orEmpty(),
        if (refusal == null) "" else label,
        allowed,
        runCatching { profileScope(origin, profile) }.getOrDefault(""),
        creation,
        job.str("asset_id"),
        epoch,
    )
}

fun Workspace.queueJobCancellation(review: JobActions, job: Record) {
    expireIfNeeded()
    val current = jobActions(job)
    if (
        !review.canCancel ||
            !current.canCancel ||
            review.generation != epoch ||
            review.account != current.account ||
            review.id != current.id ||
            review.version != current.version ||
            review.unit != current.unit ||
            review.creation != current.creation ||
            review.context != current.context
    ) {
        throw ServiceError(0, "This job changed. Review it before cancelling.")
    }
    if (review.local) return queueNewJobCancellation(job, review.generation)
    val latest = cached("/jobs/" + review.id)
    if (actionContext(latest) != review.context)
        throw ServiceError(0, "The site changed. Review this job before cancelling.")
    enqueue(listOf(change(review.id, "/jobs/${review.id}/cancel", obj(), version = review.version)))
}

fun FieldModel.cancelJob(review: JobActions) {
    perform {
        if (route.page != Page.JOB || route.id != review.id) return@perform
        try {
            workspace.queueJobCancellation(review, record)
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (issue: ServiceError) {
            throw issue
        } catch (_: Exception) {
            throw ServiceError(
                0,
                "Couldn’t save the cancellation. Check your phone’s storage and try again.",
            )
        }
        open(Route(Page.DAY), replace = true, cachedDay = true)
        if (!workspace.offline) resume()
    }
}
