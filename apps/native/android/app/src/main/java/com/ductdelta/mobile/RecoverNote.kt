package com.ductdelta.mobile

import java.time.Instant
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import org.json.JSONArray
import org.json.JSONObject

private fun changedNote(): Nothing =
    throw ServiceError(
        0,
        "The draft or its visit changed. Review the earlier copy in Saved drafts.",
    )

internal enum class NoteKind {
    JOB,
    SESSION,
    READING,
    SITE,
}

// Bind confirmation to the archive as displayed, including its original JSON.
internal class NoteRecovery(
    private val key: String,
    private val account: String,
    private val name: String,
    private val raw: String,
    val id: String,
    private val epoch: Long,
    val kind: NoteKind,
    val fields: Map<String, String>,
) {
    val data
        get() = json(raw)

    fun matches(work: Workspace): Boolean {
        if (
            work.epoch != epoch ||
                work.updateRequired ||
                !validSession(work.origin, work.profile) ||
                profileScope(work.origin, work.profile) != account
        )
            return false
        val current = work.drafts.obj(key)
        return current.str("name") == name && current.str("original") == raw
    }
}

private fun Record.nullableString(key: String) = opt(key) === JSONObject.NULL || opt(key) is String

private fun Record.decimal(key: String) =
    (opt(key) as? Number)?.toDouble()?.takeIf { it.isFinite() }

private fun Record.previousRepairs(): Int? {
    if (has("fix_record_id") && !nullableString("fix_record_id")) return null
    val latest = str("fix_record_id")
    if (!has("fix_record_ids")) return if (latest.isEmpty()) 0 else 1
    val ids = strings("fix_record_ids")
    if (
        optJSONArray("fix_record_ids")?.length() != ids.size ||
            ids.distinct().size != ids.size ||
            ids.any { !identifier.matches(it) } ||
            latest.isNotEmpty() && ids.firstOrNull() != latest
    )
        return null
    return ids.size
}

// Expo stored text, including unfinished numbers, separately from confirmation.
// Map only editor fields. Row keys, upload references and decisions never cross over.
private fun archivedRepair(data: Record, kind: String, id: String): Map<String, String>? {
    val form = data.obj("form")
    val parts = form.rows("parts")
    val gases = form.rows("refrigerant")
    val codes = form.strings("fault_codes")
    if (
        data.has("kind") && data.str("kind") != kind ||
            data.has("id") && data.id != id ||
            !identifier.matches(data.str("assetId")) ||
            data.has("fixCount") &&
                (data.int("fixCount") < 0 ||
                    data.int("fixCount").toDouble() != data.decimal("fixCount")) ||
            data.opt("proposal") !== JSONObject.NULL &&
                !(kind == "session" && data.int("proposal") > 0 && form.flag("workReviewed")) ||
            data.has("technicianStopped") && data.opt("technicianStopped") !is Boolean ||
            !data.nullableString("evidence") ||
            data.opt("after") !== JSONObject.NULL && data.decimal("after") == null ||
            kind != "session" && (!data.isNull("evidence") || !data.isNull("after")) ||
            listOf("symptom", "root_cause", "action", "notes").any { form.opt(it) !is String } ||
            listOf("verification", "otherVerification", "pendingCode").any {
                form.has(it) && form.opt(it) !is String
            } ||
            listOf("service_result", "verificationFor").any {
                form.has(it) && form.str(it) !in listOf("restored", "unverified")
            } ||
            form.has("workReviewed") && form.opt("workReviewed") !is Boolean ||
            !form.nullableString("unitRefrigerant") ||
            form.optJSONArray("parts")?.length() != parts.size ||
            parts.size > 30 ||
            form.optJSONArray("refrigerant")?.length() != gases.size ||
            gases.size > 5 ||
            form.optJSONArray("fault_codes")?.length() != codes.size ||
            codes.size > 20
    )
        return null
    if (codes.any { it.contains(',') }) return null
    val fields =
        mutableMapOf(
            "symptom" to form.str("symptom"),
            "root_cause" to form.str("root_cause"),
            "action" to form.str("action"),
            "notes" to form.str("notes"),
            "parts" to parts.size.toString(),
            "gas" to gases.size.toString(),
            "codes" to codes.joinToString(", "),
            "pendingCode" to form.str("pendingCode"),
        )
    parts.forEachIndexed { i, p ->
        if (listOf("part_number", "description", "quantity").any { p.opt(it) !is String })
            return null
        fields["part$i"] = p.str("part_number")
        fields["desc$i"] = p.str("description")
        fields["qty$i"] = p.str("quantity")
    }
    gases.forEachIndexed { i, g ->
        if (listOf("refrigerant", "charged", "recovered").any { g.opt(it) !is String }) return null
        fields["type$i"] = g.str("refrigerant")
        fields["charged$i"] = g.str("charged")
        fields["recovered$i"] = g.str("recovered")
    }
    val selection = form.str("service_result")
    val bound = form.str("verificationFor").ifEmpty { selection }
    if (bound.isNotEmpty()) {
        if (selection.isNotEmpty() && selection != bound) return null
        fields[bound] = form.str("verification")
        fields[if (bound == "restored") "unverified" else "restored"] =
            form.str("otherVerification")
    }
    return fields
}

// A change of unit must not give an unknown field or attachment a new meaning.
internal fun NoteRecovery.firstManualCopy(job: String, unit: String): Map<String, String>? {
    val record = data
    val form = record.obj("form")
    fun Record.only(vararg known: String) = keys().asSequence().all { it in known }
    fun Record.row(vararg names: String) =
        only("key", *names) && (!has("key") || opt("key") is String)
    if (
        kind != NoteKind.JOB ||
            id != job ||
            record.str("assetId") != unit ||
            record.int("fixCount") != 0 ||
            record.flag("technicianStopped") ||
            form.flag("workReviewed") ||
            !record.only(
                "kind",
                "id",
                "assetId",
                "fixCount",
                "proposal",
                "evidence",
                "after",
                "technicianStopped",
                "form",
            ) ||
            !form.only(
                "symptom",
                "root_cause",
                "action",
                "notes",
                "service_result",
                "verificationFor",
                "verification",
                "otherVerification",
                "pendingCode",
                "fault_codes",
                "parts",
                "refrigerant",
                "unitRefrigerant",
                "workReviewed",
            ) ||
            form.rows("parts").any { !it.row("part_number", "description", "quantity") } ||
            form.rows("refrigerant").any { !it.row("refrigerant", "charged", "recovered") } ||
            !form.has("service_result") &&
                !form.has("verificationFor") &&
                (form.str("verification").isNotEmpty() ||
                    form.str("otherVerification").isNotEmpty())
    )
        return null
    val copy = fields.toMutableMap()
    copy["_fixCount"] = "0"
    copy["_evidence"] = "\nclear\n\n"
    if (form.has("service_result")) copy["result"] = form.str("service_result")
    return copy.takeIf { SupplyRows(it).reviewableManualDraft }
}

private fun sameReading(saved: Record, current: Record, specs: Map<String, UnitSpec>): Boolean {
    val card = currentCard(current) ?: return false
    if (
        current.str("status") != "active" ||
            card.str("kind") != "test" ||
            saved.int("cardSeq") != card.int("seq") ||
            saved.has("stepNumber") && saved.int("stepNumber") != card.int("step") ||
            saved.has("cardTitle") && saved.str("cardTitle") != card.str("title")
    )
        return false
    val expected = card.obj("expected")
    val prior = saved.obj("expected")
    val source = expected.str("unit")
    val unit = saved.str("unit")
    val text = saved.str("text")
    val spec = specs[unit] ?: return false
    if (
        source != prior.str("unit") ||
            expected.decimal("value") != prior.decimal("value") ||
            expected.decimal("tolerance") != prior.decimal("tolerance") ||
            specs[source]?.dimension != spec.dimension ||
            convertReading(0.0, unit, source) == null
    )
        return false
    return text == "-" || spec.parse(text) != null
}

private fun sameEvidence(saved: Record, evidence: RepairEvidence?): Boolean {
    if (evidence == null) return saved.isNull("evidence") && saved.isNull("after")
    val items = runCatching { JSONArray(saved.str("evidence")) }.getOrNull() ?: return false
    return items.length() == 3 &&
        items.opt(2) == evidence.unit &&
        (items.opt(0) as? Number)?.toDouble() == evidence.card.int("seq").toDouble() &&
        (items.opt(1) as? Number)?.toDouble() == evidence.before
}

internal fun Workspace.recovery(key: String): NoteRecovery? {
    if (!key.startsWith("earlier:") || updateRequired || !validSession(origin, profile)) return null
    val item = drafts.obj(key)
    val name = item.str("name")
    val raw = item.str("original")
    val id = name.substringAfterLast(':')
    if (!identifier.matches(id)) return null
    val data = runCatching { json(raw) }.getOrNull() ?: return null
    val kind: NoteKind
    val fields: Map<String, String>
    when (name) {
        "site:$id" -> {
            if (
                data.str("name").isBlank() ||
                    data.str("name").let { it.codePointCount(0, it.length) } > 200 ||
                    data.str("address").let { it.codePointCount(0, it.length) } > 500
            )
                return null
            if (data.str("kind") == "existing") {
                if (
                    !identifier.matches(data.id) ||
                        data.has("version") && data.int("version") <= 0 ||
                        data.has("address") && !data.nullableString("address")
                )
                    return null
            } else if (
                data.str("kind") != "new" || !data.nullableString("address") || data.has("id")
            )
                return null
            kind = NoteKind.SITE
            fields =
                mapOf("mode" to "new", "site" to data.str("name"), "address" to data.str("address"))
        }
        "repair:job:$id",
        "repair:session:$id" -> {
            val standalone = name == "repair:job:$id"
            fields = archivedRepair(data, if (standalone) "job" else "session", id) ?: return null
            kind = if (standalone) NoteKind.JOB else NoteKind.SESSION
        }
        id,
        "reading:${data.int("cardSeq")}:$id" -> {
            val prior = data.obj("expected")
            if (
                data.int("cardSeq") <= 0 ||
                    data.str("text").isEmpty() ||
                    data.str("unit").isEmpty() ||
                    data.has("stepNumber") && data.int("stepNumber") !in 1..40 ||
                    data.has("cardTitle") && data.str("cardTitle").isBlank() ||
                    prior.str("unit").isEmpty() ||
                    convertReading(0.0, data.str("unit"), prior.str("unit")) == null ||
                    runCatching { Instant.parse(data.str("savedAt")) }.isFailure ||
                    prior.decimal("value") == null ||
                    prior.has("tolerance") && prior.decimal("tolerance") == null
            )
                return null
            kind = NoteKind.READING
            fields = mapOf("reading" to data.str("text"), "unit" to data.str("unit"))
        }
        else -> return null
    }
    return NoteRecovery(key, profileScope(origin, profile), name, raw, id, epoch, kind, fields)
}

// Only a deliberate action checks current access. Keep the original for
// comparison and never issue a mutation or apply an offline cache fallback.
internal suspend fun Workspace.recoverNote(
    note: NoteRecovery,
    specs: Map<String, UnitSpec>,
): Route {
    expireIfNeeded()
    if (!note.matches(this)) changedNote()
    val data = note.data
    val session = note.kind == NoteKind.SESSION || note.kind == NoteKind.READING
    val fields = Record(note.fields)
    if (note.kind == NoteKind.SITE && data.str("kind") == "existing") {
        val site = get("/sites/" + data.id)
        if (
            site.flag("saved") ||
                site.id != data.id ||
                site.int("version") < maxOf(1, data.int("version")) ||
                site.str("name").isBlank()
        )
            changedNote()
        fields
            .put("siteId", site.id)
            .put("siteVersion", site.int("version").toString())
            .put("site", site.str("name"))
            .put("selectedSite", site.str("name"))
            .put("address", site.str("address"))
    }
    val record = if (session) get("/sessions/" + note.id) else obj()
    val id = if (session) record.str("job_id") else note.id
    if (record.flag("saved") || !identifier.matches(id) || !note.matches(this)) changedNote()
    // Read unfiltered fix IDs. A hidden older report still counts on a reopened job.
    val job = checkedJob(get("/jobs/$id", false))
    expireIfNeeded()
    currentCoroutineContext().ensureActive()
    val user = profile.obj("user").id
    val version = job.int("version")
    val asset = job.str("asset_id")
    val summary = job.obj("session")
    if (
        !note.matches(this) ||
            job.id != id ||
            !assignedWork(job, user) ||
            job.flag("pending") ||
            job.flag("saved") ||
            queue.any {
                it.str("resource_id") == id || session && it.str("resource_id") == note.id
            } ||
            cached("/jobs/$id").int("version") > version
    )
        changedNote()
    var visit = obj()
    if (session) {
        visit = displayVisit(keepingSteps(cached("/sessions/" + note.id), summary))
        if (
            visit.id != note.id ||
                !visitWritable(job, visit, user, queue) ||
                summary.str("status") != visit.str("status") ||
                job.obj("asset").id != asset ||
                !identifier.matches(asset) ||
                missingStep(visit) ||
                summary.has("equipment_at_start") &&
                    summary.obj("equipment_at_start").id != asset ||
                visit.has("equipment_at_start") && visit.obj("equipment_at_start").id != asset ||
                visit.rows("events").isEmpty()
        )
            changedNote()
    } else {
        if (
            !job.isNull("session") && summary.str("status") != "abandoned" ||
                job.previousRepairs() != data.int("fixCount")
        )
            changedNote()
    }
    val route =
        when (note.kind) {
            NoteKind.SITE -> {
                if (!job.isNull("asset_id") || !job.isNull("asset") || job.previousRepairs() != 0)
                    changedNote()
                if (version == 1) fields.put("_jobSite", id)
                Route(Page.IDENTIFY, id, "", version)
            }
            NoteKind.READING -> {
                if (!sameReading(data, visit, specs)) changedNote()
                Route(Page.READING, note.id, id, data.int("cardSeq"))
            }
            NoteKind.JOB,
            NoteKind.SESSION -> {
                if (data.str("assetId") != asset || job.obj("asset").id != asset) changedNote()
                val stopped = visit.rows("events").any(::safetyStop)
                val cause = acceptedCause(visit)
                val evidence = repairReading(visit, specs)
                if (data.int("proposal") > 0) {
                    val decision =
                        visit.rows("events").lastOrNull { it.str("kind") == "conclusion_accepted" }
                    if (
                        data.flag("technicianStopped") ||
                            cause == null ||
                            decision?.obj("payload")?.int("card_seq") != data.int("proposal")
                    )
                        changedNote()
                    fields.put("proposal", cause)
                }
                fields.put(
                    "_evidence",
                    listOf(
                            visit.id,
                            if (stopped) "held" else "clear",
                            acceptedIdentity(visit),
                            evidence?.identity.orEmpty(),
                        )
                        .joinToString("\n"),
                )
                if (!stopped && !data.flag("technicianStopped") && sameEvidence(data, evidence)) {
                    data.decimal("after")?.let { after ->
                        if (evidence?.spec?.parse(plainNumber(after)) != after) changedNote()
                        fields.put("after", plainNumber(after))
                    }
                    fields.put("result", data.obj("form").opt("service_result"))
                }
                fields.put("_fixCount", (repairCount(job) ?: changedNote()).toString())
                Route(Page.REPAIR, id, asset, version)
            }
        }
    if (drafts.has(route.draft))
        throw ServiceError(
            0,
            "An editable draft already exists. Both copies are still in Saved drafts.",
        )
    saveDraft(route.draft, fields)
    return route
}
