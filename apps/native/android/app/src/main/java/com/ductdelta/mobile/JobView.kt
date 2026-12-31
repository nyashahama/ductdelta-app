package com.ductdelta.mobile

fun refusedCancellation(row: Record, jobID: String) =
    jobID.isNotEmpty() &&
        row.id.isNotEmpty() &&
        row.has("error") &&
        row.str("resource_id") == jobID &&
        row.str("method") == "POST" &&
        row.str("path") == "/v1/jobs/$jobID/cancel"

fun separateCancellation(row: Record, jobID: String) =
    refusedCancellation(row, jobID) &&
        row.int("status") in 400..499 &&
        row.int("status") !in listOf(401, 403, 404, 410)

// Keep the review link without locking an existing job. An access refusal,
// an unconfirmed creation or another outstanding change still blocks work.
private fun canContinueJob(job: Record, rows: List<Record>): Boolean {
    val row = rows.singleOrNull() ?: return false
    return separateCancellation(row, job.id) &&
        job.int("version") > 0 &&
        job.str("pending_creation").isEmpty() &&
        !job.flag("refused") &&
        !job.flag("pending")
}

/**
 * Fold only related changes into the work-order preview. The server version is never advanced
 * locally. A conflicting assignment cannot pick up a queued unit.
 */
fun jobView(original: Record, queue: List<Record>): Record {
    val id = original.id
    val session = original.obj("session").id
    val rows =
        queue.filter {
            it.str("resource_id") == id && !previousClose(it, original) ||
                session.isNotBlank() &&
                    it.str("resource_id") == session &&
                    (it.str("path").endsWith("/close") || it.str("path").endsWith("/abandon"))
        }
    if (rows.isEmpty()) return original
    val creating =
        rows.firstOrNull {
            it.str("method") == "POST" && it.str("path") == "/v1/jobs" && it.obj("body").id == id
        }
    val job =
        if (creating != null && original.int("version") == 0)
            creating
                .obj("body")
                .adding(obj("status" to "open", "version" to 1, "pending_creation" to creating.id))
        else json(original.toString())
    rows
        .firstOrNull { refusedCancellation(it, id) }
        ?.let {
            job.put("cancel_refusal", it.id)
            if (canContinueJob(original, rows)) return job
        }
    val refused = rows.any { it.has("error") }
    job.put("pending", true).put("refused", refused)
    job.put(
        "cancelling",
        !refused &&
            rows.any { it.str("method") == "POST" && it.str("path") == "/v1/jobs/$id/cancel" },
    )
    if (!refused)
        job.put(
            "pending_operation",
            when {
                job.flag("cancelling") -> JobStrings.cancelling
                rows.any { it.str("path").endsWith("/abandon") } -> JobStrings.ending
                rows.any { it.str("path").endsWith("/close") } -> JobStrings.closing
                rows.any {
                    it.str("method") == "PATCH" && it.obj("body").str("asset_id").isNotEmpty()
                } -> JobStrings.selecting
                creating != null -> JobStrings.creating
                else -> JobStrings.saving
            },
        )
    job.put(
        "can_identify",
        !refused && creating != null && rows.size == 1 && job.str("asset_id").isEmpty(),
    )
    val patch =
        rows.lastOrNull { it.str("path") == "/v1/jobs/$id" && it.str("method") == "PATCH" }
            ?: return job
    if (refused || patch.str("if_match") != "\"${job.int("version")}\"") return job
    val unit = patch.obj("body").str("asset_id")
    if (unit.isEmpty()) return job
    val added =
        rows
            .firstOrNull { it.str("path") == "/v1/assets" && it.obj("body").id == unit }
            ?.obj("body")
    val asset = patch.obj("unit_preview").takeIf { it.id == unit } ?: added ?: obj()
    val site =
        rows
            .firstOrNull {
                it.str("path") == "/v1/sites" && it.obj("body").id == asset.str("site_id")
            }
            ?.obj("body")
    val display =
        if (site == null) asset
        else
            asset.adding(
                obj("site_name" to site.str("name"), "site_address" to site.str("address"))
            )
    if (job.str("asset_id").isEmpty() && job.obj("asset").id.isEmpty())
        job.put("first_unit_link", patch.id)
    job.put("asset_id", unit)
    job.put("asset", if (display.id == unit) display else obj("id" to unit))
    return job
}

// Leads can read the team's jobs. Only the assignee may use field tools.
fun assignedWork(job: Record, user: String): Boolean =
    user.isNotEmpty() &&
        job.str("assigned_to") == user &&
        job.str("status") in listOf("open", "in_progress")

fun visitWritable(job: Record, session: Record, user: String, changes: List<Record>): Boolean {
    val link = job.obj("session")
    val asset = session.obj("equipment_at_start").id
    if (
        !assignedWork(job, user) ||
            session.id.isEmpty() ||
            link.id != session.id ||
            link.str("job_id") != job.id ||
            session.str("job_id") != job.id ||
            link.str("status") !in listOf("active", "concluded") ||
            session.str("status") !in listOf("active", "concluded") ||
            job.str("asset_id").isEmpty() ||
            asset.isNotEmpty() && asset != job.str("asset_id")
    )
        return false
    // A later check can reopen a diagnosis. An older active log cannot
    // override a conclusion already known from the work order.
    if (
        link.str("status") == "concluded" &&
            session.str("status") == "active" &&
            link.int("step_count") >= session.int("step_count")
    )
        return false
    val pending =
        changes.filter { change ->
            val target = change.str("resource_id")
            val path = change.str("path")
            target == job.id && !previousClose(change, job) ||
                target == session.id && (path.endsWith("/abandon") || path.endsWith("/close"))
        }
    return pending.isEmpty() || canContinueJob(job, pending)
}

fun safetyLog(job: Record): Record? =
    job.rows("ended_diagnoses")
        .filter { validEditID(it.id) && it.str("job_id") == job.id && it.flag("safety_reported") }
        .maxWithOrNull(compareBy({ reportTime(it.str("ended_at")) }, { it.id }))
