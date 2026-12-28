package com.ductdelta.mobile

data class CaptureRecovery(
    val target: CaptureTarget,
    val canRetry: Boolean,
    val link: String = "",
    val report: String = "",
) {
    val title: String
        get() =
            when (target) {
                CaptureTarget.PLATE -> UnitStrings.reviewPhoto
                CaptureTarget.VISIT -> MediaStrings.visitPhoto
                CaptureTarget.STEP -> MediaStrings.stepPhoto
                CaptureTarget.AUDIO -> MediaStrings.recording
            }
}

// A held unit link cannot go anywhere until the photo is resolved.
// Other selected changes, including a waiting report, open directly.
fun Workspace.syncSelection(selected: String): String {
    val link = queue.singleOrNull { it.id == selected } ?: return selected
    if (
        selected.isEmpty() ||
            link.str("method") != "PATCH" ||
            link.obj("body").str("asset_id").isEmpty()
    )
        return selected
    val plate =
        queue.firstOrNull { it.str("resource_id") == link.str("resource_id") } ?: return selected
    return if (captureRecovery(plate)?.link == selected) plate.id else selected
}

// Compare against confirmed records. A queued unit preview is not proof
// that the job still belongs to this technician or accepts a first unit.
fun Workspace.captureRecovery(row: Record): CaptureRecovery? {
    val id = row.str("resource_id")
    val user = profile.obj("user").id
    val tenant = profile.obj("tenant").id
    val body = row.obj("body")
    fun allowed(value: Record) =
        !value.flag("refused") && (!value.has("tenant_id") || value.str("tenant_id") == tenant)
    if (
        !signedIn ||
            updateRequired ||
            !validSession(origin, profile) ||
            row.str("capture_issue").isEmpty() ||
            captureStamp(row) != row.str("capture_issue") ||
            row.str("error").isEmpty() ||
            !allowed(body) ||
            queue.count { it.id == row.id } != 1
    )
        return null
    val target = captureTarget(row) ?: return null
    val current = queue.firstOrNull { it.str("resource_id") == id } ?: return null
    if (
        current.id != row.id ||
            current.str("capture_issue") != row.str("capture_issue") ||
            captureStamp(current) != row.str("capture_issue")
    )
        return null
    if (target == CaptureTarget.PLATE) {
        val (saved, blocked) = reportContext(id) ?: return null
        val job = runCatching { checkedJob(saved) }.getOrNull() ?: return null
        if (
            job.id != id ||
                !assignedWork(job, user) ||
                job.str("asset_id").isNotEmpty() ||
                job.obj("asset").length() != 0 ||
                !allowed(job) ||
                !allowed(job.obj("assignee")) ||
                job.flag("pending") ||
                "/jobs/$id" in blocked ||
                "/assets/" + body.id in blocked ||
                !validEditID(body.str("site_id")) ||
                "/sites/" + body.str("site_id") in blocked ||
                body.str("manufacturer_text").isBlank() ||
                body.str("model_text").isBlank()
        )
            return null
        val group = queue.filter { it.str("resource_id") == id }
        if (
            group.size !in 2..3 ||
                group.map { it.id }.toSet().size != group.size ||
                group.drop(1).any {
                    !validEditID(it.id) ||
                        (it.has("error") && it.int("status") != 424) ||
                        it.flag("awaiting_confirmation") ||
                        it.has("blob")
                }
        )
            return null
        val link = group[1]
        val preview = link.obj("unit_preview")
        if (
            link.str("path") != "/v1/jobs/$id" ||
                link.str("method") != "PATCH" ||
                link.str("if_match") != "\"" + job.int("version") + "\"" ||
                link.obj("body").length() != 1 ||
                link.obj("body").str("asset_id") != body.id ||
                link.has("unit_preview") &&
                    (!allowed(preview) ||
                        listOf("id", "site_id", "manufacturer_text", "model_text", "serial").any {
                            body.str(it) != preview.str(it)
                        })
        )
            return null
        if (group.size == 3) {
            val close = group[2]
            val repair = close.obj("body")
            if (
                close.str("path") != "/v1/jobs/$id/close" ||
                    close.str("method") != "POST" ||
                    repair.str("expected_asset_id") != body.id ||
                    !validEditID(repair.obj("fix_record").id) ||
                    repair.opt("expected_fix_count") != 0 ||
                    job.str("fix_record_id").isNotEmpty() ||
                    job.strings("fix_record_ids").isNotEmpty()
            )
                return null
        }
        return CaptureRecovery(target, true, link.id, group.getOrNull(2)?.id.orEmpty())
    }
    val sessionPath = "/sessions/$id"
    val visit = runCatching { cached(sessionPath) }.getOrNull() ?: return null
    if (
        visit.id != id ||
            !allowed(visit) ||
            !validEditID(visit.str("job_id")) ||
            id !in queuedAssignments()
    )
        return null
    val (saved, blocked) = reportContext(visit.str("job_id")) ?: return null
    val job = runCatching { checkedJob(saved) }.getOrNull() ?: return null
    if (
        sessionPath in blocked ||
            "/jobs/" + job.id in blocked ||
            "/assets/" + job.str("asset_id") in blocked ||
            !visitWritable(job, visit, user, emptyList()) ||
            visit.rows("events").any { it.id == body.id }
    )
        return null
    val card = body.obj("payload").int("for_card_seq")
    val retry =
        card == 0 ||
            row.int("status") == 404 &&
                !missingStep(visit) &&
                currentCard(visit)?.int("seq") == card
    return CaptureRecovery(target, retry)
}
