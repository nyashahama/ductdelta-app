package com.ductdelta.mobile

// Keep the displayed evidence separate from the technician's new decision.
// The immutable snapshot binds a later save to this refusal and assignment.
data class CheckCorrection(
    val id: String,
    val job: String,
    val session: String,
    val site: String,
    val serial: String,
    val text: String,
    private val owner: String,
    private val unit: String,
    private val version: Int,
    private val prior: List<String>,
    private val snapshot: String,
) {
    override fun toString() = "CheckCorrection"
}

private val checkID = Regex("[A-Za-z0-9_-]{1,100}")

private fun Record.checkKeys() = keys().asSequence().toSet()

private fun Record.finiteNumber(key: String) = (opt(key) as? Number)?.toDouble()?.isFinite() == true

// The earlier client wrote the reading before the verification. Preserve
// that line verbatim, even if the original diagnostic card is now offline.
private fun queuedEvidence(notes: String): Pair<String, ServiceCheck> {
    val first = notes.substringBefore('\n')
    val measured =
        first.startsWith("Repair check (step ") &&
            "): " in first &&
            " before, " in first &&
            first.endsWith(" after.")
    return if (measured) first to serviceCheck(notes.substringAfter('\n', ""), null)
    else "" to serviceCheck(notes, null)
}

fun refusedCheck(row: Record): Boolean {
    val id = row.str("resource_id")
    val body = row.obj("body")
    val fix = body.obj("fix_record")
    if (
        row.int("status") != 422 ||
            row.str("error").isBlank() ||
            row.str("method") != "POST" ||
            !id.matches(checkID) ||
            !row.id.matches(checkID) ||
            row.str("idempotency_key") != row.id ||
            !setOf(
                    "id",
                    "idempotency_key",
                    "resource_id",
                    "path",
                    "method",
                    "body",
                    "status",
                    "error",
                    "code",
                    "end_job",
                    "end_asset",
                    "end_drafts",
                )
                .containsAll(row.checkKeys()) ||
            row.has("code") && row.str("code") != "validation"
    )
        return false
    when (row.str("path")) {
        "/v1/jobs/$id/close" -> {
            val count = body.int("expected_fix_count")
            if (
                body.checkKeys() !=
                    setOf("expected_asset_id", "expected_fix_count", "fix_record") ||
                    !body.str("expected_asset_id").matches(checkID) ||
                    count < 0 ||
                    (body.opt("expected_fix_count") as? Number)?.toDouble() != count.toDouble() ||
                    fix.opt("accepted_brain_conclusion") != false
            )
                return false
        }
        "/v1/sessions/$id/close" -> if (body.length() != 1) return false
        else -> return false
    }
    val fields =
        setOf(
            "id",
            "symptom",
            "root_cause",
            "action",
            "notes",
            "accepted_brain_conclusion",
            "service_result",
            "fault_codes",
            "parts_used",
            "refrigerant",
        )
    val result = fix.str("service_result")
    val codes = fix.strings("fault_codes")
    val parts = fix.rows("parts_used")
    val gas = fix.rows("refrigerant")
    if (
        !fields.containsAll(fix.checkKeys()) ||
            !fix.id.matches(checkID) ||
            fix.opt("accepted_brain_conclusion") !is Boolean ||
            result !in listOf("restored", "unverified") ||
            fix.str("root_cause").isBlank() ||
            fix.str("action").isBlank() ||
            fix.has("symptom") && fix.opt("symptom") !is String ||
            !fix.isNull("notes") && fix.opt("notes") !is String ||
            fix.optJSONArray("fault_codes")?.length() != codes.size ||
            codes.size > 20 ||
            fix.optJSONArray("parts_used")?.length() != parts.size ||
            parts.size > 30 ||
            fix.optJSONArray("refrigerant")?.length() != gas.size ||
            gas.size > 5
    )
        return false
    for (part in parts) {
        if (
            !setOf("part_number", "description", "quantity").containsAll(part.checkKeys()) ||
                part.opt("part_number") !is String ||
                !part.isNull("description") && part.opt("description") !is String ||
                !part.finiteNumber("quantity")
        )
            return false
    }
    for (item in gas) {
        if (
            item.checkKeys() != setOf("refrigerant", "charged_lb", "recovered_lb") ||
                item.opt("refrigerant") !is String ||
                !item.finiteNumber("charged_lb") ||
                !item.finiteNumber("recovered_lb")
        )
            return false
    }
    val (reading, check) = queuedEvidence(fix.str("notes"))
    return !verificationAllowed(result, check.verification, reading.isNotEmpty())
}

fun checkCorrection(
    row: Record,
    queue: List<Record>,
    user: String,
    assignment: Record,
    visit: Record = obj(),
): CheckCorrection? {
    if (!refusedCheck(row) || user.isBlank()) return null
    val job = runCatching { checkedJob(assignment) }.getOrNull() ?: return null
    val unit = job.obj("asset")
    val link = job.obj("session")
    val body = row.obj("body")
    val review = conflictReview(row) ?: return null
    if (
        !assignedWork(job, user) ||
            !endMatches(row, job) ||
            !job.id.matches(checkID) ||
            !unit.id.matches(checkID) ||
            unit.id != job.str("asset_id")
    )
        return null
    val latest = job.str("fix_record_id")
    val prior =
        if (!job.has("fix_record_ids") && latest.isNotEmpty()) listOf(latest)
        else job.strings("fix_record_ids")
    if (
        !job.isNull("fix_record_id") && job.opt("fix_record_id") !is String ||
            job.has("fix_record_ids") &&
                job.optJSONArray("fix_record_ids")?.length() != prior.size ||
            latest.isNotEmpty() && prior.firstOrNull() != latest ||
            prior.any { !it.matches(checkID) } ||
            prior.distinct().size != prior.size ||
            body.obj("fix_record").id in prior
    )
        return null
    if (review.session.isEmpty()) {
        if (
            review.job != job.id ||
                body.str("expected_asset_id") != unit.id ||
                body.int("expected_fix_count") != prior.size ||
                !job.isNull("session") && link.str("status") !in listOf("abandoned", "closed")
        )
            return null
    } else {
        val current = if (visit.length() == 0) link else visit
        if (
            job.str("status") != "in_progress" ||
                current.id != review.session ||
                !visitWritable(job, current, user, emptyList()) ||
                !visitWritable(job, link, user, emptyList())
        )
            return null
    }
    val original =
        queue.singleOrNull {
            it.id == row.id ||
                it.str("resource_id") == job.id ||
                it.str("resource_id") == row.str("resource_id")
        } ?: return null
    val snapshot = row.toString()
    if (original.toString() != snapshot) return null
    return CheckCorrection(
        row.id,
        job.id,
        review.session,
        unit.str("site_name").trim(),
        unit.str("serial").trim(),
        review.text,
        user,
        unit.id,
        job.int("version"),
        prior,
        snapshot,
    )
}

// The caller replaces the original row in place under the queue lock.
fun correctedCheck(
    review: CheckCorrection,
    queue: List<Record>,
    user: String,
    job: Record,
    visit: Record,
    result: String,
    verification: String,
): Record? {
    val text = singleLine(verification)
    val row = queue.firstOrNull { it.id == review.id } ?: return null
    if (
        text.codePointCount(0, text.length) > 500 ||
            '\u0000' in text ||
            !verificationAllowed(result, text) ||
            checkCorrection(row, queue, user, job, visit) != review
    )
        return null
    val body = row.obj("body")
    val fix = body.obj("fix_record")
    val (reading, old) = queuedEvidence(fix.str("notes"))
    if (singleLine(old.verification).equals(text, ignoreCase = true)) return null
    val notes =
        listOf(reading, "Verification: $text", old.notes)
            .filter { it.isNotEmpty() }
            .joinToString("\n")
    if (notes.codePointCount(0, notes.length) > 4000) return null
    val corrected = fix.adding(obj("id" to uuid7(), "service_result" to result, "notes" to notes))
    val updated =
        change(
            row.str("resource_id"),
            row.str("path").removePrefix("/v1"),
            body.adding(obj("fix_record" to corrected)),
        )
    for (key in listOf("end_job", "end_asset", "end_drafts")) if (row.has(key))
        updated.put(key, row.get(key))
    return updated
}
