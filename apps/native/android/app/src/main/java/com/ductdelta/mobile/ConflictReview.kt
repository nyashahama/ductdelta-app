package com.ductdelta.mobile

data class ConflictReview(
    val title: String,
    val text: String,
    val job: String,
    val session: String,
    val report: String,
    val canRecover: Boolean,
)

// Apply both halves in one account-scoped journal write after confirmation.
// This plan has no send action, request ID, upload key or accepted decision.
data class ConflictDraft(
    val route: Route,
    val fields: Map<String, String>,
    val removeIDs: Set<String>,
    val removeDraft: String,
)

private val localID = Regex("[A-Za-z0-9_-]{1,100}")

private fun Record.namesSet() = keys().asSequence().toSet()

private fun Record.optionalText(key: String) = isNull(key) || opt(key) is String

private fun Record.decimalText(key: String) =
    (opt(key) as? Number)?.toDouble()?.let(::plainNumber).orEmpty()

// Display only known fields. Unknown changes can still be reviewed and copied
// without rendering raw JSON, storage paths or server-supplied identifiers.
fun conflictReview(row: Record): ConflictReview? {
    if (!row.has("error")) return null
    val id = row.str("resource_id")
    val path = row.str("path")
    val body = row.obj("body")
    val status = row.int("status")
    val post = row.str("method") == "POST"
    val patch = row.str("method") == "PATCH"
    val new = post && path == "/v1/jobs"
    val unit = post && path == "/v1/assets"
    val edit = patch && path == "/v1/fix-records/$id"
    val manual = post && path == "/v1/jobs/$id/close"
    val guided = post && path == "/v1/sessions/$id/close"
    val fix = if (edit) body else body.obj("fix_record")
    val payload = body.obj("payload")
    val visible = body.adding(payload).adding(payload.obj("replacement")).adding(fix)
    val title =
        when {
            new -> "New job"
            unit -> "New unit"
            edit -> "Report edits"
            manual || guided -> "Unsent repair report"
            path == "/v1/sites" -> "New site"
            path == "/v1/jobs/$id/cancel" -> "Cancel job"
            path == "/v1/jobs/$id" -> if (body.has("asset_id")) "Unit selection" else "Job change"
            path == "/v1/sessions/$id/abandon" -> "End diagnosis"
            path == "/v1/sessions/$id/conclusion" -> "Diagnosis decision"
            else ->
                when (val kind = body.str("kind")) {
                    "audio" -> voiceTitle(payload)
                    "photo" -> if (payload.int("for_card_seq") > 0) "Step photo" else "Visit photo"
                    "reading",
                    "answer",
                    "skip",
                    "correction",
                    "feedback",
                    "note" -> kind.words()
                    else -> "Unsent change"
                }
        }

    val lines = mutableListOf<String>()
    fun add(label: String, value: String) {
        if (value.isNotBlank()) lines.add("$label\n$value")
    }
    for ((key, label) in
        listOf(
            "name" to "Site",
            "reported_fault" to "Reported issue",
            "manufacturer_text" to "Manufacturer",
            "model_text" to "Model",
            "serial" to "Serial number",
            "voltage" to "Voltage",
            "text" to "Observation",
            "choice" to "Answer",
            "decision" to "Decision",
            "reason" to "Reason",
            "note" to "Note",
            "symptom" to "Symptom",
            "root_cause" to "Confirmed cause",
            "action" to "Work completed",
        )) {
        add(
            label,
            if (key == "reason") endRequest(row)?.reason ?: visible.str(key) else visible.str(key),
        )
    }
    if (new && body.id == id) add("Site", row.obj("site_preview").str("name"))
    if (unit) add("Refrigerant", body.str("refrigerant"))
    val quantity = visible.obj("quantity")
    if (quantity.decimalText("value").isNotEmpty())
        add("Reading", quantity.decimalText("value") + " " + quantity.str("unit"))
    if (edit || manual || guided) {
        add("Service result", serviceResults.toMap()[confirmedResult(fix)] ?: "Needs review")
        add("Service notes", fix.str("notes"))
        add("Fault codes", fix.strings("fault_codes").joinToString(", "))
        for ((i, part) in fix.rows("parts_used").withIndex()) {
            add(
                "Part " + (i + 1),
                joined(
                    part.str("part_number"),
                    part.str("description"),
                    part.decimalText("quantity"),
                ),
            )
        }
        for ((i, gas) in fix.rows("refrigerant").withIndex()) {
            add("Refrigerant " + (i + 1), gas.str("refrigerant"))
            add("Recovered (lb)", gas.decimalText("recovered_lb"))
            add("Charged (lb)", gas.decimalText("charged_lb"))
        }
    }
    val target = if (id.matches(localID) && status !in listOf(401, 403, 404, 410)) id else ""
    val rejectedEdit =
        edit &&
            row.str("error").isNotBlank() &&
            (!row.has("code") || row.str("code") == "validation")
    val candidate =
        status == 422 && (new || unit || manual || guided || rejectedEdit) || status == 409 && unit
    return ConflictReview(
        title,
        lines.joinToString("\n").ifEmpty { title },
        if (unit || manual || path == "/v1/jobs/$id" || path == "/v1/jobs/$id/cancel") target
        else "",
        if (guided) target else "",
        if (edit) target else "",
        candidate && target.isNotEmpty() && !row.has("blob") && captureKey(row).isEmpty(),
    )
}

private fun repairFields(fix: Record, edit: Boolean): Map<String, String>? {
    val keys =
        setOf(
            "root_cause",
            "action",
            "notes",
            "service_result",
            "fault_codes",
            "parts_used",
            "refrigerant",
        ) + if (edit) emptySet() else setOf("id", "accepted_brain_conclusion", "symptom")
    val parts = fix.rows("parts_used")
    val gas = fix.rows("refrigerant")
    val codes = fix.strings("fault_codes")
    if (
        !keys.containsAll(fix.namesSet()) ||
            !edit && (!fix.id.matches(localID) || fix.opt("accepted_brain_conclusion") != false) ||
            fix.opt("root_cause") !is String ||
            fix.opt("action") !is String ||
            !fix.optionalText("notes") ||
            fix.has("symptom") && fix.opt("symptom") !is String ||
            fix.has("service_result") &&
                fix.str("service_result") !in listOf("restored", "unverified") ||
            fix.optJSONArray("parts_used")?.length() != parts.size ||
            parts.size > 30 ||
            fix.optJSONArray("refrigerant")?.length() != gas.size ||
            gas.size > 5 ||
            fix.optJSONArray("fault_codes")?.length() != codes.size ||
            codes.size > 20 ||
            codes.any { ',' in it }
    )
        return null
    val check = serviceCheck(fix.str("notes"), null)
    val fields =
        mutableMapOf(
            "root_cause" to fix.str("root_cause"),
            "action" to fix.str("action"),
            "notes" to check.notes,
            "codes" to codes.joinToString(", "),
            "parts" to parts.size.toString(),
            "gas" to gas.size.toString(),
        )
    if (check.verification.isNotEmpty()) fields["_previousVerification"] = check.verification
    if (!edit) fields["symptom"] = fix.str("symptom")
    for ((i, part) in parts.withIndex()) {
        if (
            !setOf("part_number", "description", "quantity").containsAll(part.namesSet()) ||
                part.opt("part_number") !is String ||
                !part.optionalText("description") ||
                part.decimalText("quantity").isEmpty()
        )
            return null
        fields["part$i"] = part.str("part_number")
        fields["desc$i"] = part.str("description")
        fields["qty$i"] = part.decimalText("quantity")
    }
    for ((i, item) in gas.withIndex()) {
        if (
            item.namesSet() != setOf("refrigerant", "charged_lb", "recovered_lb") ||
                item.opt("refrigerant") !is String ||
                item.decimalText("charged_lb").isEmpty() ||
                item.decimalText("recovered_lb").isEmpty()
        )
            return null
        fields["type$i"] = item.str("refrigerant")
        fields["charged$i"] = item.decimalText("charged_lb")
        fields["recovered$i"] = item.decimalText("recovered_lb")
    }
    return fields
}

private fun identificationFields(
    body: Record,
    link: Record,
    job: Record,
    duplicate: Boolean,
): Map<String, String>? {
    val preview = link.obj("unit_preview")
    val keys =
        setOf(
            "id",
            "site_id",
            "manufacturer_text",
            "model_text",
            "serial",
            "voltage",
            "refrigerant",
            "equipment_model_id",
            "nameplate_photo_key",
        )
    if (
        job.str("asset_id").isNotEmpty() ||
            job.obj("asset").length() > 0 ||
            job.str("fix_record_id").isNotEmpty() ||
            job.strings("fix_record_ids").isNotEmpty() ||
            !keys.containsAll(body.namesSet()) ||
            !keys.all(body::optionalText) ||
            !body.id.matches(localID) ||
            !body.str("site_id").matches(localID) ||
            body.str("manufacturer_text").isBlank() ||
            body.str("model_text").isBlank() ||
            duplicate && body.str("serial").isBlank() ||
            link.str("path") != "/v1/jobs/" + job.id ||
            link.str("method") != "PATCH" ||
            link.has("blob") ||
            !link.id.matches(localID) ||
            link.id != link.str("idempotency_key") ||
            link.str("if_match") != "\"" + job.int("version") + "\"" ||
            (link.has("error") || link.has("status")) && link.int("status") != 424 ||
            link.obj("body").length() != 1 ||
            link.obj("body").str("asset_id") != body.id ||
            listOf("id", "site_id", "manufacturer_text", "model_text", "serial").any {
                preview.str(it) != body.str(it)
            } ||
            preview.str("site_name").isBlank()
    )
        return null
    // A 409 opens a search, never a preselected replacement. The technician
    // must compare the serial and site before making a new selection.
    return mapOf(
        "mode" to if (duplicate) "existing" else "new",
        "unit" to body.str("serial"),
        "manufacturer" to body.str("manufacturer_text"),
        "model" to body.str("model_text"),
        "serial" to body.str("serial"),
        "refrigerant" to body.str("refrigerant"),
        "voltage" to body.str("voltage"),
        "site" to preview.str("site_name"),
        "selectedSite" to preview.str("site_name"),
        "siteId" to body.str("site_id"),
        "address" to preview.str("site_address"),
    )
}

// Earlier changes may lack edit_source. Only the exact If-Match revision can
// supply it. Never replace a recorded visit or unit with a newer assignment.
private fun matchesOriginalEdit(row: Record, report: Record): Boolean {
    val bound =
        try {
            bindEditSource(wireMutation(row), report)
        } catch (_: ServiceError) {
            return false
        }
    if (!row.has("edit_source")) return true
    val source = row.obj("edit_source")
    val expected = bound.obj("edit_source")
    val keys = expected.namesSet()
    return source.namesSet() == keys && keys.all { source.opt(it) == expected.opt(it) }
}

fun conflictDraft(
    row: Record,
    queue: List<Record>,
    drafts: Record,
    user: String,
    job: Record,
    visit: Record,
    report: Record,
    access: (Record, Route) -> EditAccess,
): ConflictDraft? {
    val review = conflictReview(row) ?: return null
    if (user.isBlank() || !review.canRecover || !row.id.matches(localID)) return null
    val id = row.str("resource_id")
    val path = row.str("path")
    val body = row.obj("body")
    val group = queue.filter { it.str("resource_id") == id }
    val remove = group.map { it.id }.toSet()
    val create = path in listOf("/v1/jobs", "/v1/assets")
    if (
        group.firstOrNull()?.toString() != row.toString() ||
            group.size != (if (path == "/v1/assets") 2 else 1) ||
            remove.size != group.size ||
            queue.count { it.id in remove } != group.size ||
            row.str("idempotency_key") != row.id && !(create && !row.has("idempotency_key")) ||
            review.report.isEmpty() && row.has("if_match")
    )
        return null
    fun draft(route: Route, fields: Map<String, String>, removing: String = ""): ConflictDraft? {
        val restored = fields.toMutableMap()
        if (drafts.has(route.draft)) {
            val saved = drafts.obj(route.draft)
            if (
                route.page != Page.IDENTIFY ||
                    !jobSiteOnly(saved, id) ||
                    saved.str("site") != fields["site"] ||
                    saved.str("address") != fields["address"] ||
                    saved.str("siteId").isNotEmpty() && saved.str("siteId") != fields["siteId"]
            )
                return null
            if (saved.str("siteVersion").isNotEmpty())
                restored["siteVersion"] = saved.str("siteVersion")
        }
        return ConflictDraft(route, restored, remove, removing)
    }
    if (path == "/v1/jobs") {
        if (
            body.id != id ||
                !setOf("id", "reported_fault").containsAll(body.namesSet()) ||
                body.has("reported_fault") && body.opt("reported_fault") !is String
        )
            return null
        val fields = mutableMapOf<String, String>()
        val key = Route(Page.IDENTIFY, id, "", 1).draft
        if (row.has("site_preview") || drafts.has(key)) {
            // A later edit to the handoff, even just the address, belongs to
            // the original job. Never move or erase it with this recovery.
            fields.putAll(newSiteFields(row.obj("site_preview")))
            val expected = fields + mapOf("_jobSite" to id, "mode" to "new")
            val saved = drafts.obj(key)
            if (
                !jobSiteOnly(saved, id) ||
                    saved.length() != expected.size ||
                    expected.any { (k, v) -> saved.opt(k) != v }
            )
                return null
        }
        if (body.str("reported_fault").isNotBlank()) fields["fault"] = body.str("reported_fault")
        if (fields.isEmpty()) return null
        return draft(Route(Page.NEW), fields, if (drafts.has(key)) key else "")
    }
    if (review.report.isNotEmpty()) {
        val route = Route(Page.EDIT, id, report.str("asset_id"), report.int("version"))
        val parent = report.str("job_id")
        val session = report.str("session_id")
        if (!access(report, route).allowed || !matchesOriginalEdit(row, report)) return null
        if (
            queue.any { other ->
                val target = other.str("resource_id")
                other.id != row.id &&
                    (target == parent ||
                        session.isNotEmpty() && target == session ||
                        other.obj("body").obj("fix_record").id == id)
            }
        )
            return null
        return draft(route, repairFields(body, true) ?: return null)
    }
    val version = job.int("version")
    val unit = job.str("asset_id")
    val jobID = review.job.ifEmpty { visit.str("job_id") }
    if (
        !job.id.matches(localID) ||
            !assignedWork(job, user) ||
            !endMatches(row, job) ||
            version <= 0 ||
            job.flag("pending") ||
            job.id != jobID ||
            queue.any { it.str("resource_id") == job.id && it.id !in remove }
    )
        return null
    if (review.session.isEmpty()) {
        val session = job.obj("session")
        if (
            session.length() > 0 &&
                (session.str("job_id") != job.id || session.str("status") != "abandoned")
        )
            return null
        if (path == "/v1/assets") {
            val fields =
                identificationFields(body, group[1], job, row.int("status") == 409) ?: return null
            return draft(Route(Page.IDENTIFY, id, "", version), fields)
        }
        val ids = job.strings("fix_record_ids")
        if (
            body.namesSet() != setOf("expected_asset_id", "expected_fix_count", "fix_record") ||
                body.str("expected_asset_id") != unit ||
                (body.opt("expected_fix_count") as? Number)?.toDouble() != ids.size.toDouble() ||
                job.has("fix_record_ids") &&
                    job.optJSONArray("fix_record_ids")?.length() != ids.size ||
                job.str("fix_record_id").isNotEmpty() &&
                    job.str("fix_record_id") != ids.firstOrNull()
        )
            return null
    } else if (
        body.length() != 1 || visit.id != id || !visitWritable(job, visit, user, emptyList())
    )
        return null
    val fix = body.obj("fix_record")
    if (
        !unit.matches(localID) ||
            job.obj("asset").id != unit ||
            fix.id in job.strings("fix_record_ids")
    )
        return null
    val count = repairCount(job) ?: return null
    val fields = repairFields(fix, false) ?: return null
    return draft(
        Route(Page.REPAIR, job.id, unit, version),
        fields +
            mapOf("_fixCount" to count.toString(), "_evidence" to review.session + "\nclear\n\n"),
    )
}
