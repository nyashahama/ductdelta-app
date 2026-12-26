package com.ductdelta.mobile

/**
 * Fold only related changes into the work-order preview. The server version is
 * never advanced locally. A conflicting assignment cannot pick up a queued unit.
 */
fun jobView(original:Record, queue:List<Record>):Record {
    val id = original.id
    val session = original.obj("session").id
    val rows = queue.filter {
        it.str("resource_id") == id || session.isNotBlank() && it.str("resource_id") == session &&
            (it.str("path").endsWith("/close") || it.str("path").endsWith("/abandon"))
    }
    if (rows.isEmpty()) return original
    val creating = rows.firstOrNull {
        it.str("method") == "POST" && it.str("path") == "/v1/jobs" && it.obj("body").id == id
    }
    val job = if (creating != null && original.int("version") == 0)
        creating.obj("body").adding(obj("status" to "open","version" to 1,"pending_creation" to creating.id))
    else json(original.toString())
    val refused = rows.any { it.has("error") }
    job.put("pending",true).put("refused",refused)
    job.put("cancelling",!refused && rows.any {
        it.str("method") == "POST" && it.str("path") == "/v1/jobs/$id/cancel"
    })
    job.put("can_identify",!refused && creating != null && rows.size == 1 && job.str("asset_id").isEmpty())
    val patch = rows.lastOrNull { it.str("path") == "/v1/jobs/$id" && it.str("method") == "PATCH" } ?: return job
    if (refused || patch.str("if_match").trim('"').toIntOrNull() != job.int("version")) return job
    val unit = patch.obj("body").str("asset_id")
    if (unit.isEmpty()) return job
    val added = rows.firstOrNull { it.str("path") == "/v1/assets" && it.obj("body").id == unit }?.obj("body")
    val asset = patch.obj("unit_preview").takeIf { it.id == unit } ?: added ?: obj()
    val site = rows.firstOrNull { it.str("path") == "/v1/sites" && it.obj("body").id == asset.str("site_id") }?.obj("body")
    val display = if (site == null) asset else asset.adding(obj("site_name" to site.str("name"), "site_address" to site.str("address")))
    job.put("asset_id",unit)
    job.put("asset",if (display.id == unit) display else obj("id" to unit))
    return job
}

// Leads can read the team's jobs. Only the assignee may use field tools.
fun assignedWork(job:Record,user:String):Boolean =
    user.isNotEmpty() && job.str("assigned_to") == user && job.str("status") in listOf("open","in_progress")

fun visitWritable(job:Record,session:Record,user:String,changes:List<Record>):Boolean {
    val link = job.obj("session")
    val asset = session.obj("equipment_at_start").id
    if (!assignedWork(job,user) || session.id.isEmpty() || link.id != session.id ||
        link.str("job_id") != job.id || session.str("job_id") != job.id ||
        link.str("status") !in listOf("active","concluded") || session.str("status") !in listOf("active","concluded") ||
        job.str("asset_id").isEmpty() || asset.isNotEmpty() && asset != job.str("asset_id")) return false
    return changes.none { change ->
        val target = change.str("resource_id")
        val path = change.str("path")
        target == job.id || target == session.id && (path.endsWith("/abandon") || path.endsWith("/close"))
    }
}

fun safetyLog(job:Record):Record? = job.rows("ended_diagnoses").filter {
    it.id.isNotEmpty() && it.str("job_id") == job.id && it.flag("safety_reported")
}.maxByOrNull { it.str("ended_at") }
