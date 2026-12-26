package com.ductdelta.mobile

import java.time.LocalDate
import java.io.IOException

val outcomes = listOf("awaiting_part" to "Waiting for a part", "awaiting_approval" to "Waiting for approval",
    "temporary" to "Temporary work","unable_to_verify" to "Unable to verify","needs_lead" to "Lead review needed")

val planFields = listOf("result","summary","next_action","update_by","owner_id")

fun planDate(text:String):String? {
    val date = if (text.length == 8 && text.all { it in '0'..'9' }) listOf(text.take(4),text.substring(4,6),text.takeLast(2)).joinToString("-") else text
    return if (date.length != 10 || date.startsWith("0000-")) null else runCatching { LocalDate.parse(date).toString() }.getOrNull()
}

fun planReceipt(job:Record,id:String,asset:String,version:Int):Boolean =
    asset.isNotEmpty() && job.id == id && job.str("asset_id") == asset && job.int("version") > version

fun samePlan(lhs: Record,rhs: Record): Boolean {
    val a = lhs.obj("job")
    val b = rhs.obj("job")
    val left = lhs.obj("pending")
    val right = rhs.obj("pending")
    return a.id == b.id && a.int("version") == b.int("version") && a.str("asset_id") == b.str("asset_id")
        && (planFields + listOf("owner_name","job_id")).all { left.str(it) == right.str(it) }
        && left.flag("owner_active") == right.flag("owner_active") && left.flag("overdue") == right.flag("overdue")
}

fun customerUpdate(state:Record,id:String,asset:String,today:String):String? {
    val plan = state.obj("pending")
    if (state.flag("offline") || !planReceipt(state.obj("job"),id,asset,0) || plan.str("job_id") != id ||
        plan.flag("overdue") || !plan.flag("owner_active") || plan.str("owner_name").isBlank() ||
        planFields.any { plan.str(it).isBlank() }) return null
    val date = planDate(plan.str("update_by")) ?: return null
    if (date < today) return null
    val result = outcomes.toMap()[plan.str("result")] ?: return null
    return result + ". " + plan.str("summary") + "\nNext step: " + plan.str("next_action") + "\nWe’ll update you by $date."
}

fun FieldModel.companyDay(offset:Long = 0) = LocalDate.now(zone).plusDays(offset).toString()

suspend fun FieldModel.loadPlan(jobID:String,local:Record):Record {
    val state = try { workspace.get("/jobs/$jobID/follow-up",false) } catch (e: IOException) {
        if (workspace.offline && local.id == jobID) return obj("job" to local,"offline" to true)
        throw e
    }
    val pending = state.obj("pending")
    if (state.obj("job").id != jobID || (pending.length() != 0 && pending.str("job_id") != jobID))
        throw ServiceError(0,"The follow-up belongs to another job.")
    return state
}

fun FieldModel.recheckPlan(state:Record,copy:(String)->Boolean) {
    val shown = route
    val foreground = activity
    val asset = if (shown.page == Page.PLAN) shown.context else record.str("asset_id")
    perform {
        checkingPlan = true
        copyResult = ""
        try {
            if (shown.page == Page.JOB) results = obj() else record = obj()
            val fresh = loadPlan(shown.id,obj())
            if (foreground != activity || shown != route) return@perform
            if (shown.page == Page.JOB) results = fresh else record = fresh
            val update = customerUpdate(fresh,shown.id,asset,companyDay())
            if (!samePlan(state,fresh) || update == null) {
                editingPlan = false
                notice = "The follow-up changed. Review it before copying."
                return@perform
            }
            copyResult = if (copy(update)) "Copied" else "Select the update below to copy it."
        } finally { checkingPlan = false }
    }
}
