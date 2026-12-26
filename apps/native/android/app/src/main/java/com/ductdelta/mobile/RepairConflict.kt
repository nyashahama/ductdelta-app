package com.ductdelta.mobile

// Keep the office confirmation out of the technician's editable and copied
// work. A 409 never grants the phone access to a different work order.
data class RepairConflict(
    val job: String,
    val unit: String,
    val confirmed: String,
    val cause: String,
    val action: String,
    val reopened: Boolean,
    val count: Int,
) {
    val message
        get() =
            if (reopened) "The job was reopened after another repair. Your report wasn’t sent."
            else "Another repair closed this job. Your report wasn’t sent."

    val summary
        get() =
            obj(
                "job_id" to job,
                "asset_id" to unit,
                "confirmed_at" to confirmed,
                "root_cause" to cause,
                "action" to action,
                "status" to if (reopened) "in_progress" else "closed",
            )

    fun permits(next: Record): Boolean {
        val body = next.obj("body")
        return next.str("method") == "POST" &&
            next.str("path") == "/v1/jobs/$job/close" &&
            body.str("expected_asset_id") == unit &&
            body.opt("expected_fix_count") is Number &&
            body.int("expected_fix_count") > count
    }
}

fun repairConflict(row: Record, supplied: Record? = null): RepairConflict? {
    if (
        row.int("status") != 409 ||
            row.str("error").isEmpty() ||
            row.str("method") != "POST" ||
            row.has("blob") ||
            !validEditID(row.id)
    )
        return null
    val job = row.str("resource_id")
    val body = row.obj("body")
    val unit = body.str("expected_asset_id")
    val current = supplied ?: row.obj("confirmed_repair")
    val cause = current.str("root_cause").trim()
    val action = current.str("action").trim()
    val status = current.str("status")
    val count = body.int("expected_fix_count")
    if (
        !validEditID(job) ||
            !validEditID(unit) ||
            !validEditID(body.obj("fix_record").id) ||
            row.str("path") != "/v1/jobs/$job/close" ||
            !endMatches(row, obj("id" to job, "asset_id" to unit)) ||
            current.str("job_id") != job ||
            current.str("asset_id") != unit ||
            (body.opt("expected_fix_count") as? Number)?.toDouble() != count.toDouble() ||
            count < 0 ||
            status !in listOf("in_progress", "closed") ||
            reportTime(current.str("confirmed_at")) == null ||
            cause.isEmpty() ||
            action.isEmpty() ||
            '\u0000' in cause ||
            '\u0000' in action ||
            cause.codePointCount(0, cause.length) > 2000 ||
            action.codePointCount(0, action.length) > 4000
    )
        return null
    return RepairConflict(
        job,
        unit,
        current.str("confirmed_at"),
        cause,
        action,
        status == "in_progress",
        count,
    )
}

// Only a newer confirmed history on this same unit can separate the
// rejected close from active work. Unknown or incomplete lists stay blocked.
fun previousClose(row: Record, job: Record): Boolean {
    val old = repairConflict(row) ?: return false
    return job.id == old.job &&
        job.str("asset_id") == old.unit &&
        job.int("version") > 0 &&
        job.str("status") in listOf("closed", "in_progress") &&
        !job.flag("refused") &&
        (repairCount(job) ?: -1) > old.count &&
        validEditID(job.str("fix_record_id")) &&
        row.obj("body").obj("fix_record").id !in job.strings("fix_record_ids")
}

fun Workspace.repairComparison(row: Record): RepairConflict? {
    val item = repairConflict(row) ?: return null
    if (
        !signedIn ||
            updateRequired ||
            !validSession(origin, profile) ||
            queue.none { it.id == row.id && repairConflict(it) == item }
    )
        return null
    val (saved, blocked) = reportContext(item.job) ?: return null
    if ("/jobs/" + item.job in blocked || "/assets/" + item.unit in blocked) return null
    if (saved.length() > 0) {
        val job = runCatching { checkedJob(saved) }.getOrNull() ?: return null
        if (
            job.id != item.job ||
                job.str("asset_id") != item.unit ||
                job.str("assigned_to") != profile.obj("user").id ||
                job.flag("refused") ||
                job.has("tenant_id") && job.str("tenant_id") != profile.obj("tenant").id ||
                job.strings("fix_record_ids").any { "/fix-records/$it" in blocked }
        )
            return null
    }
    return item
}
