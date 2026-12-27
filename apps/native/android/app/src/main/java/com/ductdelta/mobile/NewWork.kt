package com.ductdelta.mobile

enum class NewWorkAction {
    CREATE,
    OFFLINE,
    SEARCH,
    RETRY,
}

fun newWorkAction(offline: Boolean, choosing: Boolean, saveFailed: Boolean) =
    when {
        saveFailed -> NewWorkAction.RETRY
        choosing -> NewWorkAction.SEARCH
        offline -> NewWorkAction.OFFLINE
        else -> NewWorkAction.CREATE
    }

private val jobForm = Route(Page.NEW).draft
private val siteKeys = setOf("site", "address", "siteId", "selectedSite", "siteVersion")

private fun siteDraft(id: String) = Route(Page.IDENTIFY, id, "", 1).draft

private fun Record.formFields() = keys().asSequence().associateWith { str(it) }

fun toggledReport(text: String, label: String): String {
    val lines = if (text.isEmpty()) mutableListOf() else text.split('\n').toMutableList()
    if (!lines.remove(label)) lines.add(label)
    val issue = lines.joinToString("\n")
    if (issue.codePointCount(0, issue.length) > 2000)
        throw ServiceError(0, "Shorten the issue before adding another report.")
    return issue
}

fun newSiteFields(site: Record): Map<String, String> {
    val name = site.str("name").trim()
    if (name.isEmpty()) return emptyMap()
    val fields = mutableMapOf("site" to name, "address" to site.str("address").trim())
    if (site.id.isNotEmpty()) {
        fields["siteId"] = site.id
        fields["selectedSite"] = name
        fields["siteVersion"] = site.int("version").toString()
    }
    return fields
}

fun jobSiteOnly(fields: Record, id: String) =
    id.isNotEmpty() &&
        fields.str("_jobSite") == id &&
        fields.str("mode") == "new" &&
        fields.keys().asSequence().all { it in siteKeys || it == "mode" || it == "_jobSite" }

// A search or a dismissed picker does not create a draft.
fun newWorkFields(fields: Map<String, String>): Map<String, String> {
    val edits = fields.filterKeys { it in siteKeys || it == "fault" }
    return if (edits.values.all { it.isBlank() }) emptyMap() else edits
}

internal fun removeJobSite(id: String, drafts: Record) {
    val key = siteDraft(id)
    val fields = drafts.obj(key)
    if (fields.str("_jobSite") != id) return
    val keep = fields.formFields() - siteKeys - "_jobSite" - "mode"
    if (keep.isEmpty()) drafts.remove(key) else drafts.put(key, Record(keep))
}

fun discardingJobSite(removed: List<Record>, drafts: Record): Record {
    val next = json(drafts.toString())
    for (row in removed) {
        if (row.str("path") == "/v1/jobs" && row.obj("body").id == row.str("resource_id"))
            removeJobSite(row.str("resource_id"), next)
    }
    return next
}

val Workspace.newWorkID
    get() = drafts.obj(jobForm).str("_newID")
val Workspace.savedNewWork
    get() = refreshSiteChoice(newWorkFields(drafts.obj(jobForm).formFields()))

fun Workspace.refreshSiteChoice(fields: Map<String, String>): Map<String, String> {
    val id = fields["siteId"] ?: return fields
    if (!identifier.matches(id) || fields["site"] != fields["selectedSite"]) return fields
    val row = runCatching { cached("/sites/$id") }.getOrNull() ?: return fields
    if (
        row.id != id ||
            row.str("name").isBlank() ||
            row.int("version") <= (fields["siteVersion"]?.toIntOrNull() ?: 0)
    )
        return fields
    return fields + newSiteFields(row)
}

fun Workspace.withJobSite(job: Record): Record {
    val id = job.id
    if (
        id.isEmpty() ||
            job.str("asset_id").isNotEmpty() ||
            job.obj("asset").length() > 0 ||
            job.str("status") != "open"
    )
        return job
    val draft = drafts.obj(siteDraft(id))
    if (draft.str("_jobSite") != id) return job
    if (
        !assignedWork(job, profile.obj("user").id) &&
            (job.str("assigned_to").isNotEmpty() ||
                queue.none {
                    it.str("path") == "/v1/jobs" &&
                        it.str("resource_id") == id &&
                        it.obj("body").id == id
                })
    )
        return job
    val site = refreshSiteChoice(draft.formFields())
    return job.adding(
        obj("asset" to obj("site_name" to site["site"], "site_address" to site["address"]))
    )
}

// Called inside the work journal transaction. Transfer the site exactly once.
// A retry of the pending POST must never overwrite a technician's later edits.
fun Workspace.newWorkDrafts(old: List<Record>, next: List<Record>, proposed: Record): Record {
    val before = old.map { it.id }.toSet()
    val after = next.map { it.id }.toSet()
    if (!proposed.has(jobForm) && before == after) return proposed
    val edits = json(proposed.toString())
    if (proposed.has(jobForm)) {
        val fields = newWorkFields(proposed.obj(jobForm).formFields())
        if (fields.isEmpty()) edits.remove(jobForm)
        else {
            val reserved = proposed.obj(jobForm).str("_newID")
            val valid =
                identifier.matches(reserved) && reserved[14] == '7' && reserved[19] in "89aAbB"
            edits.put(
                jobForm,
                Record(fields).put("_newID", newWorkID.ifEmpty { if (valid) reserved else uuid7() }),
            )
        }
    }
    for (row in next) {
        val id = row.str("resource_id")
        val key = siteDraft(id)
        if (row.id in before || edits.has(key)) continue
        val path = row.str("path")
        if (path == "/v1/jobs" && row.obj("body").id == id) {
            val site = newSiteFields(row.obj("site_preview"))
            if (site.isNotEmpty())
                edits.put(key, Record(site).put("mode", "new").put("_jobSite", id))
        } else if (
            path == "/v1/jobs/$id" &&
                row.obj("body").str("asset_id").isNotEmpty() &&
                drafts.obj(key).str("_jobSite") == id
        ) {
            val site = drafts.obj(key).formFields().filterKeys { it in siteKeys }
            edits.put(key, Record(site).put("mode", "new").put("_jobSite", id))
        }
    }
    for (row in old) {
        if (row.id in after) continue
        val id = row.str("resource_id")
        if (
            row.has("end_drafts") ||
                row.str("path") !in listOf("/v1/jobs/$id/cancel", "/v1/jobs/$id") ||
                edits.obj(siteDraft(id)).str("_jobSite") != id
        )
            continue
        val receipt = runCatching { cached("/jobs/$id") }.getOrNull() ?: continue
        if (
            receipt.id == id &&
                (receipt.str("status") == "cancelled" || receipt.str("asset_id").isNotEmpty())
        )
            removeJobSite(id, edits)
    }
    return edits
}

// Return the updated draft for review if either the draft or its location changed.
fun Workspace.restartNewWork(
    expected: Map<String, String>,
    generation: Long,
    key: String? = null,
): Map<String, String>? {
    expireIfNeeded()
    if (!signedIn || updateRequired || generation != epoch)
        throw ServiceError(0, "Reopen the form to check this account.")
    val current = savedNewWork
    if (key != null && key != newWorkID || current != newWorkFields(expected)) return current
    saveDraft(jobForm, null)
    return null
}

fun Workspace.queueNewJob(fields: Map<String, String>, id: String) {
    expireIfNeeded()
    if (
        !signedIn ||
            updateRequired ||
            !identifier.matches(id) ||
            queue.any { it.str("resource_id") == id } ||
            drafts.has(siteDraft(id)) ||
            cached("/jobs/$id").length() > 0
    )
        throw ServiceError(0, "Check the saved job before creating another.")
    val choice = refreshSiteChoice(fields)
    val issue = fields["fault"].orEmpty().trim()
    val name = choice["site"].orEmpty().trim()
    val address = choice["address"].orEmpty().trim()
    val site = choice["siteId"].orEmpty()
    if (issue.codePointCount(0, issue.length) > 2000)
        throw ServiceError(0, "Use up to 2,000 characters for the reported issue.")
    if (
        name.codePointCount(0, name.length) > 200 ||
            address.codePointCount(0, address.length) > 500 ||
            name.isEmpty() && (address.isNotEmpty() || site.isNotEmpty()) ||
            site.isNotEmpty() && (!identifier.matches(site) || name != choice["selectedSite"])
    ) {
        throw ServiceError(0, "Check the site name and address or clear the site.")
    }
    val body = obj("id" to id)
    if (issue.isNotEmpty()) body.put("reported_fault", issue)
    val row = change(id, "/jobs", body)
    if (name.isNotEmpty()) {
        val preview = obj("name" to name, "address" to address)
        if (site.isNotEmpty())
            preview.put("id", site).put("version", choice["siteVersion"]?.toIntOrNull() ?: 0)
        row.put("site_preview", preview)
    }
    enqueue(listOf(row), jobForm)
}

val commonReports = listOf("No cooling", "No heat", "Water leak", "Poor airflow", "Unusual noise")

fun FieldModel.toggleNewReport(label: String) {
    if (busy || route.page != Page.NEW) return
    try {
        set("fault", toggledReport(fields["fault"].orEmpty(), label))
        error = ""
    } catch (issue: ServiceError) {
        error = issue.message.orEmpty()
    }
}

fun FieldModel.pickJobSite(site: Record = obj(), new: Boolean = false) {
    if (busy || route.page != Page.NEW) return
    val chosen = newSiteFields(site)
    results = obj()
    fields = fields - siteKeys - "siteQuery" - "siteMode" + chosen
    if (new) fields = fields + ("siteMode" to "new")
    set("site", chosen["site"].orEmpty())
    focusRequest = if (new) "site" else "section-selected-site"
    error = ""
}

fun FieldModel.cancelJobSiteSearch() {
    fields = fields - "siteMode" - "siteQuery"
    focusRequest = "section-selected-site"
    results = obj()
    error = ""
}

fun FieldModel.findJobSites(more: Boolean = false, retry: Boolean = false) {
    if (busy || route.page != Page.NEW) return
    val opening = field("siteMode") != "find"
    focusRequest = ""
    fields = fields + ("siteMode" to "find")
    val term = field("siteQuery")
    val previous = if (more) results else obj()
    val base = query("/sites", "q" to term, "limit" to "50")
    if (!more) results = obj()
    perform {
        try {
            val data = workspace.directoryPage(base, previous, preferSaved = opening && !retry)
            if (route.page != Page.NEW || field("siteMode") != "find" || field("siteQuery") != term)
                return@perform
            val sites = data.rows("items").filter { it.str("name").isNotBlank() }
            results = data.adding(obj("items" to org.json.JSONArray(sites), "term" to term))
        } catch (failure: ServiceError) {
            if (failure.status in listOf(403, 404, 410)) results = obj()
            throw failure
        }
    }
}

fun FieldModel.createNewWork() {
    val generation = workspace.epoch
    perform {
        if (route.page != Page.NEW || generation != workspace.epoch) return@perform
        val id = workspace.newWorkID.ifEmpty { uuid7() }
        workspace.queueNewJob(fields, id)
        clearForm()
        open(Route(Page.JOB, id), replace = true)
        // A server refusal belongs to this saved job. Never redirect to the queue.
        if (!workspace.offline) resume()
    }
}
