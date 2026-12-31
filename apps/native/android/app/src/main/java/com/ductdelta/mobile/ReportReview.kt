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
    if (id.isNotEmpty() && !validReportSession(id)) throw ServiceError(0, ReportStrings.wrongVisit)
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
                throw ServiceError(0, ReportStrings.wrongVisit)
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
            return ReportStrings.originalChanged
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

private fun FieldModel.clearHandoff() {
    record = obj()
    results = obj()
    reportLinks = null
    reportEquipment = obj()
}

fun FieldModel.copyReport(customer: Boolean, copy: (String) -> Boolean) {
    val shown = route
    val foreground = activity
    val previous = ReportHandoff(record, evidence)
    if (shown.page != Page.REPORT || shown.id != previous.id) return
    val text = previous.text(customer, workspace.offline) ?: return
    perform {
        if (activity != foreground || route != shown) return@perform
        copyResult = null
        workspace.expireIfNeeded()
        val response =
            try {
                if (workspace.offline) null else workspace.get(shown.path, false)
            } catch (error: ServiceError) {
                if (route == shown && reportRefused(error.status)) clearHandoff()
                throw error
            }
        if (activity != foreground || route != shown || previous != ReportHandoff(record, evidence))
            return@perform
        // Recheck receipts and refusals even if coverage was lost after opening the report.
        val saved = workspace.handoffSource(workspace.cached(shown.path), shown, previous)
        if (saved == null) {
            clearHandoff()
            throw ServiceError(0, OfficeStrings.verifyFailed)
        }
        val local = if (record.flag("saved")) saved.adding(obj("saved" to true)) else saved
        if (ReportHandoff(local, evidence) != previous) {
            record = if (workspace.offline) saved.adding(obj("saved" to true)) else local
            notice = OfficeStrings.savedChanged
            prepareReport()
            return@perform
        }
        if (response == null) {
            if (!customer) copyResult = CopyFeedback(CopyTarget.OFFICE, copy(text))
            return@perform
        }
        val latest =
            workspace.handoffSource(response, shown, previous)
                ?: throw ServiceError(0, OfficeStrings.verifyFailed)
        val fresh = ReportHandoff(latest, evidence)
        workspace.store(shown.path, latest)
        record = latest
        if (fresh != previous) {
            notice =
                when {
                    customer && fresh.current == false -> OfficeStrings.copiedEarlier
                    customer && fresh.current == null -> OfficeStrings.copiedUnconfirmed
                    else -> OfficeStrings.changed
                }
            prepareReport()
            return@perform
        }
        val target = if (customer) CopyTarget.CUSTOMER else CopyTarget.OFFICE
        copyResult = CopyFeedback(target, copy(text))
    }
}
