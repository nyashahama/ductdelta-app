package com.ductdelta.mobile

import java.io.IOException
import java.util.Base64

// A disputed proposal cannot populate a fresh report. Preserve its unsent
// version for this account until explicit discard or a new close-out.
fun reviewRepair(
    form: Map<String, String>,
    fingerprint: String,
    stopped: Boolean,
): Map<String, String> {
    if (form.isEmpty()) return form
    val fromProposal = guidedRepair { form[it].orEmpty() }
    // Ending a visit need not increment the parent job's version.
    val visit = fingerprint.substringBefore('\n')
    val source = form["_evidence"].orEmpty().substringBefore('\n')
    val retired = fromProposal && (stopped || visit.isEmpty() || visit != source)
    if (!retired && form["_evidence"] == fingerprint) return form
    val next =
        (if (retired) form.filterKeys { it in listOf("symptom", "notes", "_fixCount") } else form)
            .toMutableMap()
    if (fromProposal && !retired) next["_fromProposal"] = "yes"
    for (key in
        listOf("after", "previousAfter", "confirmAfter", "result", "accepted", "proposal")) next
        .remove(key)
    next["_evidence"] = fingerprint
    next["_original"] =
        form["_original"]
            ?: Base64.getEncoder().encodeToString(Record(form).toString().toByteArray())
    return next
}

internal inline fun guidedRepair(value: (String) -> String) =
    value("proposal").isNotEmpty() || value("accepted") == "yes" || value("_fromProposal") == "yes"

val FieldModel.stopped
    get() = results.rows("events").any(::safetyStop)
val FieldModel.evidence
    get() = repairReading(results, specs)
val FieldModel.evidenceKey
    get() =
        listOf(
                results.id,
                if (stopped) "held" else "clear",
                acceptedIdentity(results),
                evidence?.identity.orEmpty(),
            )
            .joinToString("\n")

suspend fun FieldModel.prepareReport(acceptedVisit: Record? = null) {
    val closing = route.page == Page.REPAIR
    if (closing) {
        repairReady = false
        if (earlierReport(Record(fields), record)) {
            fields = emptyMap()
            results = obj()
            return
        }
    }
    if (!closing) {
        val shown = route
        val original = record
        reportEquipment = obj()
        val unit = workspace.reportUnit(original)
        if (
            route != shown ||
                record.id != original.id ||
                !workspace.signedIn ||
                workspace.updateRequired
        )
            throw kotlinx.coroutines.CancellationException()
        if (unit.id == record.str("asset_id")) reportEquipment = unit
    }
    val job = if (closing) route.id else record.str("job_id")
    val summary = record.obj("session")
    val active = summary.str("status") in listOf("active", "concluded")
    val id = if (closing) (if (active) summary.id else "") else record.str("session_id")
    results = obj()
    if (id.isNotEmpty() && !validReportSession(id))
        throw ServiceError(0, "The visit does not match this report.")
    if (
        acceptedVisit != null &&
            closing &&
            acceptedVisit.id == id &&
            acceptedVisit.str("job_id") == job
    )
        results = acceptedVisit
    else if (id.isNotBlank()) {
        try {
            val visit = workspace.get("/sessions/$id")
            if (visit.id != id || visit.str("job_id") != job)
                throw ServiceError(0, "The visit does not match this report.")
            results =
                if (closing) workspace.displayVisit(keepingSteps(visit, summary))
                else workspace.displayVisit(visit, readOnly = true)
            if (closing && missingStep(results)) results = results.adding(obj("missing" to true))
        } catch (e: IOException) {
            if (!workspace.signedIn || workspace.updateRequired) throw e
            if (closing)
                results =
                    workspace.displayVisit(obj("id" to id, "job_id" to job, "missing" to true))
        }
    }
    val cause = acceptedCause(results)
    if (closing && fields.isEmpty() && cause != null && !missingStep(results)) {
        fields =
            mapOf(
                "_evidence" to evidenceKey,
                "root_cause" to cause,
                "proposal" to cause,
                "accepted" to "yes",
            )
    } else if (closing && fields.isNotEmpty()) {
        val reviewed = reviewRepair(fields, evidenceKey, stopped || results.flag("missing"))
        if (reviewed != fields) {
            fields = reviewed
            workspace.saveDraft(route.draft, Record(reviewed))
        }
    }
    if (closing) repairReady = true
    if (!closing) editDeadline = workspace.editAccess(record, route).deadline
    if (
        route.page == Page.EDIT &&
            record.int("version") == route.version &&
            record.str("asset_id") == route.context
    ) {
        val saved = fields
        prefill(record)
        originalEdit = fields
        if (saved.isNotEmpty()) fields = saved
        if ("_editContext" !in fields) fields = fields + ("_editContext" to editContext)
    }
}

fun reportEditContext(report: Record) =
    listOf("job_id", "session_id", "confirmed_by").joinToString("|") { report.str(it) }

private val FieldModel.editContext
    get() = reportEditContext(record)

val FieldModel.editProblem: String
    get() {
        if (route.page != Page.EDIT) return ""
        if (editFailure.isNotEmpty()) return editFailure
        if ("_editContext" in fields && fields["_editContext"] != editContext)
            return "The original visit changed. Copy your edits before opening the latest report."
        return workspace.editLinkIssue(record, route).orEmpty()
    }

val FieldModel.editChanged
    get() =
        route.page == Page.EDIT &&
            originalEdit.isNotEmpty() &&
            changedReportEdits(originalEdit, fields)

fun FieldModel.leaveEditor() = perform {
    workspace.saveDraft(route.draft, null)
    clearForm()
    open(reportDestination, replace = true)
}

fun FieldModel.copyReport(customer: Boolean, copy: (String) -> Boolean) {
    val shown = route
    val foreground = activity
    val previous = ReportHandoff(record, evidence)
    if (shown.page != Page.REPORT || shown.id != previous.id) return
    val text = previous.text(customer, workspace.offline) ?: return
    perform {
        if (activity != foreground || route != shown) return@perform
        copyResult = ""
        val marker = if (customer) "Customer" else "Office"
        if (workspace.offline) {
            if (customer) return@perform
            copyResult = marker + if (copy(text)) " notes copied" else " notes available to select"
            return@perform
        }
        val latest =
            try {
                workspace.get(shown.path, false)
            } catch (error: ServiceError) {
                if (route == shown && reportRefused(error.status)) {
                    record = obj()
                    results = obj()
                }
                throw error
            }
        if (activity != foreground || route != shown || previous != ReportHandoff(record, evidence))
            return@perform
        val fresh = ReportHandoff(latest, evidence)
        if (!fresh.verifies(previous)) throw ServiceError(0, "Couldn’t verify this report.")
        // A later receipt may have arrived while the request was in flight.
        val saved = workspace.cached(shown.path)
        val local = ReportHandoff(saved, evidence)
        if (!local.verifies(previous)) {
            record = obj()
            results = obj()
            throw ServiceError(0, "Couldn’t verify this report.")
        }
        if (local != previous) {
            record = saved
            notice = "The saved report changed. Review it before copying."
            prepareReport()
            return@perform
        }
        workspace.store(shown.path, latest)
        record = latest
        if (fresh != previous) {
            notice =
                when {
                    customer && fresh.current == false ->
                        "Nothing copied. This is an earlier visit."
                    customer && fresh.current == null ->
                        "Nothing copied. Couldn’t confirm this visit."
                    else -> "The report changed. Review the update before copying."
                }
            prepareReport()
            return@perform
        }
        copyResult = marker + if (copy(text)) " text copied" else " text available to select"
    }
}
