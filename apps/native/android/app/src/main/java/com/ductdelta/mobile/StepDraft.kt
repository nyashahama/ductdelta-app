package com.ductdelta.mobile

// Visit drafts survive navigation and restart. Only a reviewed check can supply
// a sequence for a new report. Older unscoped fields stay available for review.
data class StepDraft(val seq: Int) {
    val skip
        get() = "skip-$seq"

    val feedback
        get() = "feedback-$seq"

    val details
        get() = "why-$seq"

    val rejection
        get() = "reason-$seq"

    companion object {
        val skips = listOf("unsafe", "no_access", "no_tool", "not_applicable", "other")
        val reasons =
            listOf(
                "wrong_unit_type",
                "already_checked",
                "unsafe_suggestion",
                "inaccurate_citation",
                "other",
            )
    }

    fun report(kind: String, visit: Record, fields: Map<String, String>): StepReport? {
        val reason = fields[if (kind == "skip") skip else feedback] ?: return null
        if (!(kind == "skip" && reason in skips || kind == "feedback" && reason in reasons))
            return null
        val card = currentCard(visit) ?: return null
        val event = visit.rows("events").lastOrNull { it.str("kind") == "step_card" } ?: return null
        if (
            visit.str("status") != "active" ||
                card.int("seq") != seq ||
                card.str("kind") == "conclude" ||
                event.flag("pending") ||
                event.int("seq") != seq
        )
            return null
        return StepReport(
            visit.id,
            visit.str("job_id"),
            event.id,
            this,
            kind,
            reason,
            fields[details].orEmpty().trim(),
        )
    }
}

data class StepReport(
    val visit: String,
    val job: String,
    val eventID: String,
    val draft: StepDraft,
    val kind: String,
    val reason: String,
    val note: String,
)

fun Workspace.queueStepReport(
    route: Route,
    job: Record,
    shown: StepReport,
    fields: Map<String, String>,
): Record {
    val current = currentDecision(route, job)
    if (shown.draft.report(shown.kind, current.visit, fields) != shown)
        throw ServiceError(0, VisitStrings.changedBeforeSubmit)
    if (shown.note.codePointCount(0, shown.note.length) > 1000 || '\u0000' in shown.note)
        throw ServiceError(0, VisitStrings.detailsLimit)
    val payload =
        obj(
            "for_card_seq" to shown.draft.seq,
            "reason" to shown.reason,
            "note" to shown.note.ifBlank { null },
        )
    if (shown.kind == "feedback")
        payload.put("request_alternative", shown.reason != "unsafe_suggestion")
    val row = event(route.id, shown.kind, payload)
    val keep = remainingVisitFields(fields, row)
    enqueue(listOf(row), route.draft, if (keep.isEmpty()) null else Record(keep))
    return row
}

fun FieldModel.sendStepReport(shown: StepReport, generation: Long) {
    val screen = route
    perform {
        if (
            workspace.epoch != generation ||
                route != screen ||
                editingResult != null ||
                shown.draft.report(shown.kind, workspace.displayVisit(record), fields) != shown
        )
            return@perform
        val row = workspace.queueStepReport(screen, currentWork, shown, fields)
        clearForm()
        finishSave(listOf(row), screen)
    }
}

data class UnsentStepFields(val seq: Int, val names: List<String>, val text: String)

fun unsentStepFields(
    fields: Map<String, String>,
    card: Record?,
    proposal: ProposalFeedback?,
): List<UnsentStepFields> {
    val current = mutableSetOf<String>()
    if (card != null) {
        val draft = StepDraft(card.int("seq"))
        current +=
            if (card.str("kind") == "conclude") listOf(draft.rejection)
            else listOf(draft.skip, draft.feedback, draft.details)
    }
    if (proposal != null) current += listOf(proposal.reason, proposal.note)
    val labels =
        listOf(
            "skip" to VisitStrings.skip,
            "feedback" to VisitStrings.feedback,
            "why" to VisitStrings.details,
            "reason" to VisitStrings.rejectReason,
            "proposal-reason" to VisitStrings.proposalFeedback,
            "proposal-note" to VisitStrings.proposalDetails,
        )
    val sequences = fields.keys.mapNotNull { it.substringAfterLast('-').toIntOrNull() }.toSet() + 0
    return sequences.sorted().mapNotNull { seq ->
        val names = mutableListOf<String>()
        val lines = mutableListOf<String>()
        for ((key, label) in labels) {
            val name = if (seq == 0) key else "$key-$seq"
            val value = fields[name].orEmpty().trim()
            if (name in current || value.isEmpty()) continue
            names += name
            val choice = key in listOf("skip", "feedback", "proposal-reason")
            lines +=
                label + " · " + if (choice) VisitStrings.reason(value).ifEmpty { value } else value
        }
        if (names.isEmpty()) null else UnsentStepFields(seq, names, lines.joinToString("\n"))
    }
}
