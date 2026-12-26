package com.ductdelta.mobile

import java.io.IOException
import java.util.Base64

// A disputed proposal cannot populate a fresh report. Preserve its unsent
// version for this account until explicit discard or a new close-out.
fun reviewRepair(form:Map<String,String>,fingerprint:String,stopped:Boolean):Map<String,String> {
    if (form.isEmpty() || form["_evidence"] == fingerprint) return form
    val fromProposal = !form["proposal"].isNullOrEmpty() || form["accepted"] == "yes" || form["_fromProposal"] == "yes"
    val next = (if (stopped && fromProposal) form.filterKeys { it in listOf("symptom","notes") } else form).toMutableMap()
    if (fromProposal && !stopped) next["_fromProposal"] = "yes"
    for (key in listOf("after","previousAfter","confirmAfter","result","accepted","proposal")) next.remove(key)
    next["_evidence"] = fingerprint
    next["_original"] = form["_original"] ?: Base64.getEncoder().encodeToString(Record(form).toString().toByteArray())
    return next
}

val FieldModel.stopped get() = results.rows("events").any(::safetyStop)
val FieldModel.evidence get() = repairReading(results,specs)
val FieldModel.evidenceKey get() = listOf(results.id,if (stopped) "held" else "clear",acceptedIdentity(results),evidence?.identity.orEmpty()).joinToString("\n")

suspend fun FieldModel.prepareReport(acceptedVisit:Record? = null) {
    val closing = route.page == Page.REPAIR
    val job = if (closing) route.id else record.str("job_id")
    val summary = record.obj("session")
    val active = summary.str("status") in listOf("active","concluded")
    val id = if (closing) (if (active) summary.id else "") else record.str("session_id")
    results = obj()
    if (acceptedVisit != null && closing && acceptedVisit.id == id) results = acceptedVisit
    else if (id.isNotBlank()) {
        try {
            val visit = workspace.get("/sessions/$id")
            if (visit.id != id || visit.str("job_id") != job) throw ServiceError(0,"The visit does not match this report.")
            results = if (closing) workspace.displayVisit(keepingSteps(visit,summary)) else visit
            if (closing && missingStep(results)) results = results.adding(obj("missing" to true))
        } catch (e:IOException) {
            if (!workspace.signedIn || workspace.updateRequired) throw e
            if (closing) results = workspace.displayVisit(obj("id" to id,"job_id" to job,"missing" to true))
        }
    }
    val cause = acceptedCause(results)
    if (closing && fields.isEmpty() && cause != null && !missingStep(results)) {
        fields = mapOf("_evidence" to evidenceKey,"root_cause" to cause,"proposal" to cause,"accepted" to "yes")
    } else if (closing && fields.isNotEmpty()) {
        val reviewed = reviewRepair(fields,evidenceKey,stopped || results.flag("missing"))
        if (reviewed != fields) {
            workspace.saveDraft(route.draft,Record(reviewed))
            fields = reviewed
        }
    }
    if (route.page == Page.EDIT && record.int("version") == route.version && record.str("asset_id") == route.context) {
        val saved = fields
        prefill(record)
        originalEdit = fields
        if (saved.isNotEmpty()) fields = saved
    }
}

val FieldModel.editChanged get() = route.page == Page.EDIT && originalEdit.isNotEmpty() && fields != originalEdit

fun FieldModel.leaveEditor() = perform {
    workspace.saveDraft(route.draft,null)
    clearForm()
    open(Route(Page.REPORT,route.id),replace = true)
}

fun FieldModel.copyReport(customer:Boolean,copy:(String)->Boolean) {
    val shown = route
    val foreground = activity
    val previous = record
    val text = if (customer) customerReport(previous,evidence) else previous.str("fsm_summary")
    perform {
        copyResult = ""
        val marker = if (customer) "Customer" else "Office"
        if (workspace.offline && !customer) {
            copyResult = marker + if (copy(text)) " notes copied" else " notes available to select"
            return@perform
        }
        val latest = try { workspace.get(shown.path,false) } catch (error:ServiceError) {
            if (error.status in listOf(403,404)) { record = obj(); results = obj() }
            throw error
        }
        if (activity != foreground || route != shown) return@perform
        if (latest.id.isBlank() || latest.id != previous.id || latest.str("job_id") != previous.str("job_id") ||
            latest.str("asset_id") != previous.str("asset_id") || latest.str("asset_id").isBlank() ||
            latest.int("version") < previous.int("version")) throw ServiceError(0,"Couldn’t verify this report.")
        workspace.store(shown.path,latest)
        record = latest
        val current = if (customer) customerReport(latest,evidence) else latest.str("fsm_summary")
        if (latest.int("version") != previous.int("version") || current != text ||
            latest.str("session_id") != previous.str("session_id") || text.isEmpty()) {
            notice = "The report changed. Review the update before copying."
            prepareReport()
            return@perform
        }
        copyResult = marker + if (copy(current)) " text copied" else " text available to select"
    }
}
