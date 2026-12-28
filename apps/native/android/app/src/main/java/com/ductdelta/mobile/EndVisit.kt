package com.ductdelta.mobile

val endReasons =
    listOf(
        "fixed_without_app" to EndVisitStrings.fixed,
        "wrong_asset" to EndVisitStrings.wrongUnit,
        "escalated" to EndVisitStrings.escalated,
        "other" to EndVisitStrings.other,
    )

data class EndRequest(val reason: String, val note: String)

// Keep the original wording available, even for a retired reason.
fun endRequest(row: Record): EndRequest? {
    val visit = row.str("resource_id")
    val body = row.obj("body")
    val reason = body.str("reason")
    if (
        !validReportSession(visit) ||
            !validReportSession(row.id) ||
            !validReportSession(body.str("event_id")) ||
            row.str("method") != "POST" ||
            row.str("path") != "/v1/sessions/$visit/abandon" ||
            row.has("blob") ||
            reason.isBlank()
    )
        return null
    return EndRequest(endReason(reason).ifEmpty { reason }, body.str("note"))
}

fun endReason(value: String) = endReasons.firstOrNull { it.first == value }?.second.orEmpty()

// Classify only the recognized reason fields. A typed note may contain
// exactly the same words as the code for a safety stop.
class VisitDraftSummary(fields: Map<String, String>) {
    val safety: Boolean
    val feedback: Boolean
    val observation: Boolean

    init {
        val keys = unsentStepFields(fields, null, null).flatMap { it.names }.toSet()
        safety =
            keys.any { name ->
                when {
                    name.startsWith("skip") -> fields[name] == "unsafe"
                    name.startsWith("feedback") || name.startsWith("proposal-reason") ->
                        fields[name] == "unsafe_suggestion"
                    else -> false
                }
            }
        feedback = keys.isNotEmpty()
        observation =
            fields.any { (key, value) ->
                key !in keys && key != "end" && key != "endNote" && value.isNotBlank()
            }
    }
}

// Freeze everything the technician is about to give up. Autosaving these
// same fields while the prompt is open doesn't change the decision.
fun visitEnding(target: VisitTools, fields: Map<String, String>, edits: Record): VisitEnding {
    val key = Route(Page.VISIT, target.id, target.job).draft
    return VisitEnding(
        target,
        fields.toMap(),
        endingDrafts(edits, target.job, target.id, false) - key,
    )
}

data class VisitEnding(
    val target: VisitTools,
    val fields: Map<String, String>,
    val drafts: Map<String, String>,
) {
    val reason = fields["end"].orEmpty()
    val note = fields["endNote"].orEmpty().trim()
    val problem =
        when {
            endReason(reason).isEmpty() -> EndVisitStrings.chooseReason
            '\u0000' in note -> CommonStrings.unsupported
            note.codePointCount(0, note.length) > 2000 -> CommonStrings.tooLong
            else -> ""
        }
    private val summary = VisitDraftSummary(fields)
    private val losses = buildList {
        val pages = drafts.keys.mapNotNull { Route.fromDraft(it)?.page }
        if (Page.REPAIR in pages) add(EndVisitStrings.repairReport)
        if (Page.READING in pages) add(EndVisitStrings.reading)
        if (summary.safety) add(EndVisitStrings.safety)
        else if (summary.feedback) add(EndVisitStrings.feedback)
        if (Page.VISIT in pages || summary.observation) add(EndVisitStrings.observation)
    }
    val label = if (losses.isEmpty()) VisitStrings.end else EndVisitStrings.discard
    val detail = EndVisitStrings.detail(endReason(reason), losses, summary.safety)
}

fun Workspace.queueEnd(review: VisitEnding): Record {
    expireIfNeeded()
    val target = review.target
    val route = Route(Page.VISIT, target.id, target.job)
    val job = cached("/jobs/" + target.job)
    val draft = drafts.obj(route.draft)
    val saved = draft.keys().asSequence().associateWith { draft.str(it) }
    if (
        !signedIn ||
            updateRequired ||
            review.problem.isNotEmpty() ||
            review != visitEnding(target, saved, drafts) ||
            target !=
                visitTools(
                    route,
                    job,
                    displayVisit(cached(route.path)),
                    profile.obj("user").id,
                    queue,
                    epoch,
                )
    )
        throw ServiceError(0, EndVisitStrings.changed)
    val body = obj("reason" to review.reason, "event_id" to uuid7())
    if (review.note.isNotEmpty()) body.put("note", review.note)
    enqueue(listOf(change(target.id, route.path + "/abandon", body)))
    return job
}

fun FieldModel.endVisit(review: VisitEnding) {
    perform {
        if (visitTarget != review.target || review.fields != fields || !flush()) return@perform
        val job = workspace.queueEnd(review)
        clearForm()
        open(Route(Page.JOB, job.id), replace = true, savedJob = job)
    }
}
