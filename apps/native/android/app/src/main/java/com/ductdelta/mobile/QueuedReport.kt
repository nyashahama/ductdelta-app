package com.ductdelta.mobile

// A local close has no server version or customer update. Bind the preview
// to its owner and assignment so that a receipt or refusal retires it.
data class QueuedReport(
    val id: String,
    val office: String,
    private val scope: String,
    private val epoch: Long,
    private val report: String,
    private val job: String,
    private val unit: String,
    private val session: String,
    private val version: Int,
)

fun Workspace.queuedReport(id: String, specs: Map<String, UnitSpec> = emptyMap()): QueuedReport? {
    if (updateRequired || !validSession(origin, profile)) return null
    val row = queue.singleOrNull { it.id == id } ?: return null
    if (row.str("method") != "POST" || row.has("error") || row.has("status") || row.has("blob"))
        return null
    val resource = row.str("resource_id")
    val path = row.str("path")
    val body = row.obj("body")
    val fix = body.obj("fix_record")
    val guided = path == "/v1/sessions/$resource/close"
    if (
        (!guided && path != "/v1/jobs/$resource/close") ||
            !listOf(id, resource, fix.id).all(::validReportSession)
    )
        return null
    val visit =
        if (guided) runCatching { cached("/sessions/$resource") }.getOrNull() ?: return null
        else obj()
    val jobID = if (guided) visit.str("job_id") else resource
    val user = profile.obj("user").id
    val tenant = profile.obj("tenant").id
    if (!validReportSession(jobID)) return null
    val (original, blocked) = reportContext(jobID) ?: return null
    val saved = runCatching { cached("/jobs/$jobID") }.getOrNull() ?: return null
    val confirmed = runCatching { cached("/fix-records/" + fix.id) }.getOrNull() ?: return null
    if (confirmed.length() != 0 || "/fix-records/" + fix.id in blocked || "/jobs/$jobID" in blocked)
        return null

    // A first selection can still be waiting behind an offline creation.
    // Never overlay a replacement on a different confirmed unit.
    val others =
        queue.filter {
            it.id != id &&
                it.str("resource_id") in listOf(resource, jobID) &&
                !separateCancellation(it, jobID) &&
                !previousClose(it, saved)
        }
    if (
        others.any {
            it.has("error") ||
                it.has("status") ||
                it.str("path").endsWith("/close") ||
                it.str("path").endsWith("/abandon")
        }
    )
        return null
    val job = jobView(if (saved.length() == 0) obj("id" to jobID) else saved, others)
    val unit = job.obj("asset")
    val link = job.obj("session")
    val assignee = job.obj("assignee")
    val creating =
        saved.length() == 0 && job.str("pending_creation").isNotEmpty() && !job.has("assigned_to")
    if (
        job.id != jobID ||
            (!assignedWork(job, user) && !creating) ||
            job.flag("cancelling") ||
            assignee.has("active") && !assignee.flag("active") ||
            unit.id != job.str("asset_id") ||
            !validReportSession(unit.id) ||
            saved.str("asset_id").isNotEmpty() && saved.str("asset_id") != unit.id ||
            "/assets/" + unit.id in blocked ||
            listOf(job, unit, assignee, visit, link, visit.obj("equipment_at_start"), fix).any {
                it.flag("refused") || it.has("tenant_id") && it.str("tenant_id") != tenant
            }
    )
        return null
    val latest = original.str("fix_record_id")
    val prior =
        if (!original.has("fix_record_ids") && latest.isNotEmpty()) listOf(latest)
        else original.strings("fix_record_ids")
    if (latest.isNotEmpty() && prior.firstOrNull() != latest || fix.id in prior) return null
    if (guided) {
        if (
            visit.id != resource ||
                job.str("status") != "in_progress" ||
                !visitWritable(job, visit, user, others) ||
                !visitWritable(job, link, user, others)
        )
            return null
    } else {
        if (
            body.str("expected_asset_id") != unit.id ||
                (body.opt("expected_fix_count") as? Number)?.toDouble() != prior.size.toDouble() ||
                link.length() > 0 && link.str("status") !in listOf("closed", "abandoned")
        )
            return null
    }
    val symptom =
        visit
            .rows("events")
            .firstOrNull { it.str("kind") == "symptom" }
            ?.obj("payload")
            ?.str("text")
            .orEmpty()
    val issue = fix.str("symptom").ifBlank { symptom }.ifBlank { job.str("reported_fault") }
    val reading = if (guided) repairReading(displayVisit(visit), specs) else null
    val text = queuedSummary(fix, unit, issue, reading) ?: return null
    return QueuedReport(
        id,
        text,
        profileScope(origin, profile),
        epoch,
        fix.id,
        jobID,
        unit.id,
        visit.id,
        job.int("version"),
    )
}

fun Workspace.queuedOffice(
    shown: QueuedReport,
    specs: Map<String, UnitSpec> = emptyMap(),
): String? = shown.office.takeIf { queuedReport(shown.id, specs) == shown }

// Match the server's FormatFSMSummary, including pounds and the Unicode limit.
private fun queuedSummary(
    fix: Record,
    unit: Record,
    issue: String,
    evidence: RepairEvidence?,
): String? {
    val name = singleLine(unit.str("manufacturer_text") + " " + unit.str("model_text"))
    val serial = singleLine(unit.str("serial")).ifEmpty { "N/A" }
    if (
        name.isEmpty() ||
            issue.isBlank() ||
            fix.str("root_cause").isBlank() ||
            fix.str("action").isBlank()
    )
        return null
    val lines =
        mutableListOf(OfficeStrings.unit(name, serial), OfficeStrings.symptom(singleLine(issue)))
    val codes = fix.strings("fault_codes")
    if (codes.isNotEmpty()) lines.add(OfficeStrings.codes(singleLine(codes.joinToString(", "))))
    lines.add(OfficeStrings.cause(singleLine(fix.str("root_cause"))))
    lines.add(OfficeStrings.action(singleLine(fix.str("action"))))
    if (fix.str("service_result").isNotEmpty()) {
        val result = confirmedResult(fix, evidence)
        lines.add(OfficeStrings.service(serviceResults.toMap()[result] ?: CommonStrings.review))
    }
    fun amount(item: Record, key: String) =
        (item.opt(key) as? Number)?.toDouble()?.takeIf { it.isFinite() }?.let(::plainNumber)
    val parts =
        fix.rows("parts_used").map { part ->
            val count = amount(part, "quantity") ?: return null
            val detail = singleLine(part.str("description"))
            OfficeStrings.part(
                singleLine(part.str("part_number")) + (if (detail.isEmpty()) "" else " ($detail)"),
                count,
            )
        }
    val gas =
        fix.rows("refrigerant").map { item ->
            val recovered = amount(item, "recovered_lb") ?: return null
            val charged = amount(item, "charged_lb") ?: return null
            OfficeStrings.gas(singleLine(item.str("refrigerant")), recovered, charged)
        }
    if (parts.isNotEmpty()) lines.add(OfficeStrings.parts(parts.joinToString("; ")))
    if (gas.isNotEmpty()) lines.add(OfficeStrings.refrigerant(gas.joinToString("; ")))
    val notes = singleLine(fix.str("notes"))
    if (notes.isNotEmpty()) lines.add(OfficeStrings.notes(notes))
    val text = lines.joinToString("\n")
    return if (text.codePointCount(0, text.length) > 1500)
        text.take(text.offsetByCodePoints(0, 1499)) + "…"
    else text
}
