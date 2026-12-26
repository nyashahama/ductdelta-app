package com.ductdelta.mobile

val endReasons =
    listOf(
        "fixed_without_app" to "Fixed without guidance",
        "wrong_asset" to "Wrong unit",
        "escalated" to "Contacted a lead",
        "other" to "Other",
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
            endReason(reason).isEmpty() -> "Choose a reason."
            '\u0000' in note -> "Remove the unsupported character."
            note.codePointCount(0, note.length) > 2000 -> "Use up to 2,000 characters."
            else -> ""
        }
    private val losses = buildList {
        val pages = drafts.keys.mapNotNull { Route.fromDraft(it)?.page }
        if (Page.REPAIR in pages) add("repair report")
        if (Page.READING in pages) add("reading")
        if (
            Page.VISIT in pages ||
                fields.any { it.key !in listOf("end", "endNote") && it.value.isNotBlank() }
        )
            add("observation")
    }
    val label = if (losses.isEmpty()) "End diagnosis" else "End and discard drafts"
    val detail =
        endReason(reason) +
            ". The job stays open." +
            if (losses.isEmpty()) " Guided checks for this visit will end."
            else {
                val list =
                    losses.dropLast(1).joinToString(", ") +
                        (if (losses.size > 1) " and " else "") +
                        losses.last()
                " Once the server confirms, this phone will delete the unsent $list drafts for this visit."
            }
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
        throw ServiceError(0, "The visit or draft changed. Review it before ending the diagnosis.")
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
