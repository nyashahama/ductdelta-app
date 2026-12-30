package com.ductdelta.mobile

import java.io.IOException
import java.time.LocalDate

val outcomes =
    listOf(
        "awaiting_part" to PlanStrings.part,
        "awaiting_approval" to PlanStrings.approval,
        "temporary" to PlanStrings.temporary,
        "unable_to_verify" to ReportStrings.unverified,
        "needs_lead" to PlanStrings.needsLead,
    )

val planFields = listOf("result", "summary", "next_action", "update_by", "owner_id")

fun planDate(text: String): String? {
    val date =
        if (text.length == 8 && text.all { it in '0'..'9' })
            listOf(text.take(4), text.substring(4, 6), text.takeLast(2)).joinToString("-")
        else text
    return if (date.length != 10 || date.startsWith("0000-")) null
    else runCatching { LocalDate.parse(date).toString() }.getOrNull()
}

// Interpret dates as company calendar days, never as instants in the phone's time zone.
data class PlanCalendar(val minimum: LocalDate, val selection: LocalDate)

fun planCalendar(draft: String, plan: Record, today: String): PlanCalendar {
    val first = LocalDate.parse(today)
    val expired = if (plan.flag("overdue")) planDate(plan.str("update_by")) else null
    val minimum = expired?.let { maxOf(first, LocalDate.parse(it).plusDays(1)) } ?: first
    val selection = planDate(draft)?.let { LocalDate.parse(it) } ?: minimum
    return PlanCalendar(minimum, maxOf(minimum, selection))
}

// Only an explicit null means the visit is awaiting identification. A missing
// or malformed unit must never confirm a draft with an empty route context.
private fun planUnit(job: Record): String? {
    val asset = job.str("asset_id")
    if (job.has("asset_id") && job.isNull("asset_id")) return if (job.isNull("asset")) "" else null
    if (!validReportSession(asset) || job.obj("asset").length() > 0 && job.obj("asset").id != asset)
        return null
    return asset
}

fun planReceipt(job: Record, id: String, asset: String, version: Int): Boolean =
    validReportSession(id) && job.id == id && planUnit(job) == asset && job.int("version") > version

fun samePlan(lhs: Record, rhs: Record): Boolean {
    val a = lhs.obj("job")
    val b = rhs.obj("job")
    val left = lhs.obj("pending")
    val right = rhs.obj("pending")
    return a.id == b.id &&
        a.int("version") == b.int("version") &&
        planUnit(a) == planUnit(b) &&
        (planFields + listOf("owner_name", "job_id")).all { left.str(it) == right.str(it) } &&
        left.flag("owner_active") == right.flag("owner_active") &&
        left.opt("overdue") == right.opt("overdue")
}

internal fun savedDateWarning(plan: Record, today: String): String? {
    val date = plan.str("update_by")
    if (planDate(date) != date) return PlanStrings.unverifiedDate
    if (date < today || plan.flag("overdue")) return PlanStrings.overdue
    return if (plan.opt("overdue") == false) null else PlanStrings.unverifiedDate
}

fun customerUpdate(state: Record, id: String, asset: String, today: String): String? {
    val plan = state.obj("pending")
    if (
        state.flag("offline") ||
            state.flag("blocked") ||
            !planReceipt(state.obj("job"), id, asset, 0) ||
            plan.str("job_id") != id ||
            savedDateWarning(plan, today) != null ||
            !plan.flag("owner_active") ||
            plan.str("owner_name").isBlank() ||
            planFields.any { plan.str(it).isBlank() }
    )
        return null
    val result = outcomes.toMap()[plan.str("result")] ?: return null
    return PlanStrings.customerMessage(
        result,
        plan.str("summary"),
        plan.str("next_action"),
        plan.str("update_by"),
    )
}

fun FieldModel.companyDay(offset: Long = 0) = LocalDate.now(zone).plusDays(offset).toString()

suspend fun FieldModel.loadPlan(jobID: String, local: Record) = workspace.followUp(jobID, local)

private fun Workspace.planAccess(row: Record) =
    !row.flag("refused") &&
        (!row.has("tenant_id") || row.str("tenant_id") == profile.obj("tenant").id)

fun Workspace.planRoute(job: Record, id: String): Route? {
    val user = profile.obj("user")
    val assignee = job.obj("assignee")
    if (
        !signedIn ||
            updateRequired ||
            !validSession(origin, profile) ||
            !validReportSession(id) ||
            job.id != id ||
            !assignedWork(job, user.id) ||
            assignee.length() > 0 && (assignee.id != user.id || !assignee.flag("active")) ||
            listOf(profile, user, job, assignee, job.obj("asset")).any { !planAccess(it) } ||
            job.str("pending_creation").isNotEmpty() ||
            jobView(job, queue).flag("pending") ||
            job.int("version") <= 0
    )
        return null
    return Route(Page.PLAN, id, planUnit(job) ?: return null, job.int("version"))
}

// Follow-up responses omit the session. Check the full work order again
// at save time in case the visit was queued to end while the form was open.
internal fun Workspace.planStillCurrent(route: Route, saved: Record): Boolean {
    if (saved.length() == 0) return true
    if (saved.id != route.id) return false
    if (saved.int("version") >= route.version) return planRoute(saved, route.id) == route
    // An older work order cannot override a fresh assignment. It can
    // still identify the visit that has an unsent close or end.
    val linked =
        saved.str("asset_id") == route.context &&
            visitWritable(saved, saved.obj("session"), profile.obj("user").id, emptyList())
    return !linked || !jobView(saved, queue).flag("pending")
}

suspend fun Workspace.followUp(jobID: String, local: Record? = null): Record {
    val state =
        try {
            get("/jobs/$jobID/follow-up", false)
        } catch (e: IOException) {
            if (!offline || local == null || local.id != jobID) throw e
            obj("job" to local, "offline" to true)
        }
    val job = state.obj("job")
    val pending = state.obj("pending")
    if (job.id != jobID || (pending.length() != 0 && pending.str("job_id") != jobID))
        throw ServiceError(0, PlanStrings.wrongJob)
    val saved = local ?: cached("/jobs/$jobID")
    val route = planRoute(job, jobID)
    if (route == null || !planAccess(pending) || !planStillCurrent(route, saved))
        return state.adding(obj("blocked" to true))
    if (local != null) recoverPlanRepair(local, state)
    return state
}

fun FieldModel.recheckPlan(state: Record, copy: (String) -> Boolean) {
    val shown = route
    val foreground = activity
    val asset = if (shown.page == Page.PLAN) shown.context else record.str("asset_id")
    perform {
        checkingPlan = true
        copyResult = null
        try {
            if (shown.page == Page.JOB) results = obj() else record = obj()
            val fresh = workspace.followUp(shown.id)
            if (foreground != activity || shown != route) return@perform
            if (shown.page == Page.JOB) results = fresh else record = fresh
            val update = customerUpdate(fresh, shown.id, asset, companyDay())
            if (!samePlan(state, fresh) || update == null) {
                editingPlan = false
                notice = PlanStrings.changed
                return@perform
            }
            copyResult = CopyFeedback(CopyTarget.FOLLOW_UP, copy(update))
        } finally {
            checkingPlan = false
        }
    }
}
