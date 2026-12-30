package com.ductdelta.mobile

import org.json.JSONArray

private const val planMarker = "_repairAtPlan"

// The follow-up receipt omits the diagnosis and repair history. Bind the
// local form to the submitted plan before sending, then compare it against
// the next full job and the saved plan, including after a lost response.
private fun Workspace.planStamp(source: Route, job: Record, form: Record, plan: Record): String? {
    val unit = job.obj("asset")
    val visit = job.obj("session")
    val assigned = job.obj("assignee")
    val user = profile.obj("user").id
    val tenant = profile.obj("tenant").id
    val active = visit.str("status") in setOf("active", "concluded")
    val current = source.copy(version = job.int("version"))
    if (
        !validSession(origin, profile) ||
            updateRequired ||
            source.version <= 0 ||
            !validReportSession(source.id) ||
            !validReportSession(source.context) ||
            job.id != source.id ||
            job.str("asset_id") != source.context ||
            unit.id != source.context ||
            !assignedWork(job, user) ||
            assigned.length() > 0 && (assigned.id != user || !assigned.flag("active")) ||
            listOf(job, unit, assigned, visit, plan).any {
                it.flag("refused") || it.has("tenant_id") && it.str("tenant_id") != tenant
            } ||
            job.flag("pending") ||
            job.flag("saved") ||
            visit.length() > 0 &&
                (visit.str("job_id") != source.id || !validReportSession(visit.id)) ||
            form.str("_evidence").substringBefore('\n') != (if (active) visit.id else "") ||
            form.str("_evidence").isEmpty() ||
            guidedRepair { form.str(it) } && !active ||
            runCatching { closeEvidence(current, job) }.getOrNull()?.refused != false ||
            planFields.any { plan.str(it).isBlank() }
    )
        return null

    val identity =
        listOf("assigned_to", "status", "opened_at", "reported_fault", "fix_record_id").map {
            job.str(it)
        }
    val equipment =
        listOf("site_id", "serial", "model_text", "manufacturer_text", "equipment_model_id").map {
            unit.str(it)
        }
    val session = listOf(visit.id, visit.str("status"), visit.str("created_at"))
    val fields =
        form
            .keys()
            .asSequence()
            .filter { it != planMarker }
            .sorted()
            .map { listOf(it, form.str(it)) }
            .toList()
    val input =
        JSONArray(
            listOf(
                profileScope(origin, profile),
                source.draft,
                identity,
                equipment,
                session,
                job.rows("ended_diagnoses").map { it.id },
                job.strings("fix_record_ids"),
                planFields.map { plan.str(it) },
                fields,
            )
        )
    return localStamp(input.toString().toByteArray())
}

// A separate journal write can reorder the JSON keys without editing the
// form. Snapshot all values, including the retry key, before suspending.
private fun Record.planSnapshot(): Map<String, String>? {
    val result = mutableMapOf<String, String>()
    for (key in keys()) result[key] = opt(key) as? String ?: return null
    return result
}

// The form accepts compact dates and preserves outer whitespace in drafts.
private fun matchesPlanDraft(fields: Map<String, String>, body: Record): Boolean {
    if (body.length() != planFields.size) return false
    return planFields.all { key ->
        val typed = fields[key].orEmpty().trim()
        val value = if (key == "update_by") planDate(typed) else typed
        typed.isNotEmpty() && value == body.str(key)
    }
}

suspend fun Workspace.submitPlan(route: Route, body: Record, key: String) {
    val submitted = drafts.obj(route.draft).planSnapshot()
    if (
        route.page != Page.PLAN ||
            route.version !in 1 until Int.MAX_VALUE ||
            key.isEmpty() ||
            submitted == null ||
            submitted["_key"] != key ||
            !matchesPlanDraft(submitted, body)
    )
        throw ServiceError(0, PlanStrings.review)
    val source = route.copy(page = Page.REPAIR)
    val job = cached(source.path)
    if (!planStillCurrent(route, job)) throw ServiceError(0, PlanStrings.checkJob)
    val form = drafts.obj(source.draft)
    if (form.length() > 0 && job.int("version") == route.version) {
        planStamp(source, job, form, body)?.let { stamp ->
            saveDraft(source.draft, form.adding(obj(planMarker to stamp)))
        }
    }
    val receipt = request(route.path, "POST", body, key, route.version)
    // A save and a replay both return the job from the original one-version update.
    val expected = route.copy(version = route.version + 1)
    if (
        planRoute(receipt, route.id) != expected ||
            drafts.obj(route.draft).planSnapshot() != submitted
    )
        throw ServiceError(0, PlanStrings.unconfirmed)
    saveDraft(route.draft, null)
}

internal fun Workspace.recoverPlanRepair(local: Record, state: Record): Route? {
    val version = local.int("version")
    val asset = local.str("asset_id")
    if (version <= 1 || offline || state.flag("offline") || state.flag("blocked")) return null
    val target = Route(Page.REPAIR, local.id, asset, version)
    val source = target.copy(version = version - 1)
    val form = drafts.obj(source.draft)
    val stamp = form.str(planMarker)
    val job = state.obj("job")
    val plan = state.obj("pending")
    if (
        stamp.isEmpty() ||
            drafts.has(target.draft) ||
            job.id != local.id ||
            job.int("version") != version ||
            job.str("asset_id") != asset ||
            job.str("assigned_to") != local.str("assigned_to") ||
            job.str("status") != local.str("status") ||
            job.flag("refused") ||
            job.has("tenant_id") && job.str("tenant_id") != profile.obj("tenant").id ||
            plan.str("job_id") != local.id ||
            planStamp(source, local, form, plan) != stamp
    )
        return null
    val latest = cached(target.path)
    if (latest.int("version") != version || planStamp(source, latest, form, plan) != stamp)
        return null
    movePlanRepair(source.draft, target.draft, json(form.toString()).apply { remove(planMarker) })
    return target
}

suspend fun Workspace.resumePlanRepair(route: Route, job: Record): Route? {
    val version = job.int("version")
    if (
        route.page != Page.REPAIR ||
            version <= 1 ||
            route.id != job.id ||
            route.context != job.str("asset_id") ||
            route.version !in (version - 1)..version ||
            offline ||
            job.flag("saved") ||
            !assignedWork(job, profile.obj("user").id) ||
            job.flag("pending") ||
            drafts.has(route.copy(version = version).draft) ||
            drafts.obj(route.copy(version = version - 1).draft).str(planMarker).isEmpty()
    )
        return null
    val state = followUp(job.id)
    return recoverPlanRepair(job, state)
}
