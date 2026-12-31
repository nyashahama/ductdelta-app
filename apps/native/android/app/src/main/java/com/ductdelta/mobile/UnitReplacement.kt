package com.ductdelta.mobile

// Bind confirmation to the exact queued changes and draft on screen.
data class UnitApproval(
    val queue: QueueReview,
    val draft: DraftRemoval?,
    val target: Route,
    val issue: String,
    val originalSite: List<String>,
) {
    override fun toString() = "UnitApproval"
}

class UnitReplacement(
    val approval: UnitApproval,
    val creation: Record,
    val entered: Record,
    val existing: Record,
    val fields: Map<String, String>?,
) {
    val target
        get() = approval.target

    val destination: String
        get() {
            val unit =
                joined(existing.str("model_text"), UnitStrings.shortSerial(existing.str("serial")))
            val site = joined(existing.str("site_name"), existing.str("site_address"))
            return unit + "\n" + site
        }

    val siteChanged
        get() = entered.str("site_id") != existing.str("site_id")

    val modelChanged
        get() =
            entered.str("model_text").trim().lowercase() !=
                existing.str("model_text").trim().lowercase()

    val earlierCopy
        get() = approval.draft?.key?.startsWith("earlier:") == true

    val hasPhoto
        get() = creation.str("blob") == "photo"

    val actionLabel
        get() = if (hasPhoto) UnitStrings.linkAndRemovePhoto else UnitStrings.useExisting

    val confirmation: String
        get() {
            val difference =
                when {
                    siteChanged && modelChanged -> UnitStrings.confirmDifferentSiteAndModel
                    siteChanged -> UnitStrings.confirmDifferentSite
                    modelChanged -> UnitStrings.confirmDifferentModel
                    else -> ""
                }
            return listOf(
                    difference,
                    destination,
                    UnitStrings.replaceLocal,
                    if (hasPhoto) UnitStrings.removeLocalPhoto else "",
                    if (fields == null) "" else UnitStrings.keepReport,
                )
                .filter(String::isNotEmpty)
                .joinToString("\n\n")
        }
}

private fun heldManualFields(row: Record, job: String, unit: String): Map<String, String>? {
    val body = row.obj("body")
    val fix = body.obj("fix_record")
    if (
        row.str("path") != "/v1/jobs/$job/close" ||
            row.str("method") != "POST" ||
            row.has("if_match") ||
            row.id != row.str("idempotency_key") ||
            body.keys().asSequence().toSet() !=
                setOf("expected_asset_id", "expected_fix_count", "fix_record") ||
            body.str("expected_asset_id") != unit ||
            (body.opt("expected_fix_count") as? Number)?.toDouble() != 0.0
    )
        return null
    val fields = repairFields(fix, false)?.toMutableMap() ?: return null
    val result = fix.str("service_result")
    if (result.isNotEmpty()) {
        fields["result"] = result
        fields[result] = fields.remove("_previousVerification").orEmpty()
    }
    fields["_evidence"] = "\nclear\n\n"
    fields["_fixCount"] = "0"
    return fields
}

private fun Workspace.previousSite(id: String, site: String): Record? {
    val draft = drafts.obj(Route(Page.IDENTIFY, id, "", 1).draft)
    if (draft.length() > 0) {
        if (!jobSiteOnly(draft, id) || draft.str("siteId") != site || draft.str("site").isBlank())
            return null
        return obj("name" to draft.str("site"), "address" to draft.str("address"))
    }
    val key =
        drafts.keys().asSequence().singleOrNull {
            it.startsWith("earlier:") && drafts.obj(it).str("name") == "site:" + id
        } ?: return null
    val note = recovery(key) ?: return null
    return note.data.takeIf {
        note.kind == NoteKind.SITE && it.str("kind") == "existing" && it.id == site
    }
}

fun Workspace.unitReplacement(id: String): UnitReplacement? {
    if (queue.firstOrNull { it.str("resource_id") == id }?.has("existing_unit") != true) return null
    val snapshot = queueReview(id) ?: return null
    if (snapshot.unconfirmed || snapshot.count !in 2..3) return null
    val (job, blocked) = reportContext(id) ?: return null
    val tenant = profile.obj("tenant").id
    val version = job.int("version")
    val path = "/jobs/$id"
    val group = queue.filter { it.str("resource_id") == id }
    val create = group[0]
    val link = group[1]
    val body = create.obj("body")
    val site = body.str("site_id")
    val preview = link.obj("unit_preview")
    fun allowed(row: Record) =
        !row.flag("refused") && (!row.has("tenant_id") || row.str("tenant_id") == tenant)
    val existing = unitConflict(create, blocked = blocked) ?: return null
    val permitted =
        setOf(
            "id",
            "site_id",
            "manufacturer_text",
            "model_text",
            "serial",
            "refrigerant",
            "voltage",
            "equipment_model_id",
            "nameplate_photo_key",
        )
    if (
        job.id != id ||
            !assignedWork(job, profile.obj("user").id) ||
            !firstRepairHistory(job) ||
            version !in 1 until Int.MAX_VALUE ||
            job.flag("pending") ||
            !job.isNull("asset_id") ||
            !job.isNull("asset") ||
            !listOf(profile, profile.obj("user"), job, job.obj("assignee"), preview)
                .all(::allowed) ||
            path in blocked ||
            "/assets/" + body.id in blocked ||
            "/sites/$site" in blocked ||
            !create.has("error") ||
            create.has("if_match") ||
            create.has("idempotency_key") && create.id != create.str("idempotency_key") ||
            body.keys().asSequence().any {
                it !in permitted || !body.isNull(it) && body.opt(it) !is String
            } ||
            (if (!create.has("blob")) captureKey(create).isNotEmpty()
            else captureTarget(create) != CaptureTarget.PLATE || captureKey(create).isEmpty()) ||
            group.map { it.id }.toSet().size != group.size ||
            group.any { item ->
                !identifier.matches(item.id) || queue.count { it.id == item.id } != 1
            } ||
            group.drop(1).any {
                it.has("blob") || (it.has("error") || it.has("status")) && it.int("status") != 424
            } ||
            link.id != link.str("idempotency_key") ||
            link.str("method") != "PATCH" ||
            link.str("path") != "/v1$path" ||
            link.str("if_match") != "\"$version\"" ||
            link.obj("body").length() != 1 ||
            link.obj("body").str("asset_id") != body.id ||
            queue.any {
                it.str("resource_id") != id &&
                    (it.str("path") == "/v1$path" ||
                        it.str("path").startsWith("/v1$path/") ||
                        it.obj("body").str("job_id") == id ||
                        it.obj("body").str("asset_id") == body.id)
            }
    )
        return null
    val entered = unitPreview(body)
    if (link.has("unit_preview")) {
        if (
            listOf("id", "site_id", "manufacturer_text", "model_text", "serial").any {
                body.str(it) != preview.str(it)
            }
        )
            return null
        entered.put("site_name", preview.str("site_name"))
        entered.put("site_address", preview.str("site_address"))
    } else
        previousSite(id, site)?.let { saved ->
            entered.put("site_name", saved.str("name"))
            entered.put("site_address", saved.str("address"))
        }
    val target = Route(Page.REPAIR, id, existing.id, version + 1)
    val source = Route(Page.REPAIR, id, body.id, version + 1)
    val edits =
        drafts
            .keys()
            .asSequence()
            .filter { key ->
                Route.fromDraft(key)?.let { it.page == Page.REPAIR && it.id == id } == true
            }
            .toList()
    var fields: Map<String, String>? = null
    var draft: DraftRemoval? = null
    val archives =
        drafts
            .keys()
            .asSequence()
            .filter {
                it.startsWith("earlier:") &&
                    drafts.obj(it).str("name").equals("repair:job:" + id, ignoreCase = true)
            }
            .toList()
    if (archives.isNotEmpty()) {
        val key = archives.singleOrNull() ?: return null
        if (group.size != 2 || edits.isNotEmpty()) return null
        draft = draftRemoval(key) ?: return null
        fields = recovery(key)?.firstManualCopy(id, body.id) ?: return null
    } else if (group.size == 3) {
        if (edits.isNotEmpty()) return null
        fields = heldManualFields(group[2], id, body.id) ?: return null
    } else if (edits.isNotEmpty()) {
        if (edits != listOf(source.draft)) return null
        draft = draftRemoval(source.draft) ?: return null
        val form = drafts.obj(source.draft)
        if (
            form.keys().asSequence().any { form.opt(it) !is String } ||
                form.str("_fixCount") != "0" ||
                form.str("_evidence") != "\nclear\n\n" ||
                guidedRepair { form.str(it) }
        )
            return null
        fields = form.keys().asSequence().associateWith { form.str(it) }
        if (!SupplyRows(fields).reviewableManualDraft) return null
    }
    val approval =
        UnitApproval(
            snapshot,
            draft,
            target,
            job.str("reported_fault"),
            listOf(entered.str("site_name"), entered.str("site_address")),
        )
    return UnitReplacement(approval, create, entered, existing, fields)
}
