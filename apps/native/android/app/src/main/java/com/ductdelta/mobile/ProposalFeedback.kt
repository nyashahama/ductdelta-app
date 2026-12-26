package com.ductdelta.mobile

// Acceptance adds a decision event. Feedback still identifies the reviewed card.
data class ProposalFeedback(
    val visit: String,
    val job: String,
    val seq: Int,
    val eventID: String,
    val cause: String,
    val action: String,
) {
    val reason
        get() = "proposal-reason-$seq"

    val note
        get() = "proposal-note-$seq"

    companion object {
        val reasons =
            listOf(
                "unsafe_suggestion",
                "wrong_unit_type",
                "already_checked",
                "inaccurate_citation",
                "other",
            )
    }

    fun remaining(fields: Map<String, String>) =
        (fields - reason - note).filterValues { it.isNotBlank() }
}

fun proposalFeedback(visit: Record): ProposalFeedback? {
    if (visit.str("status") != "concluded" || missingStep(visit)) return null
    val card = currentCard(visit) ?: acceptedProposal(visit) ?: return null
    val event = visit.rows("events").lastOrNull { it.str("kind") == "step_card" } ?: return null
    if (
        card.str("kind") != "conclude" ||
            event.int("seq") != card.int("seq") ||
            event.flag("pending")
    )
        return null
    val proposal = card.obj("conclusion")
    return ProposalFeedback(
        visit.id,
        visit.str("job_id"),
        card.int("seq"),
        event.id,
        proposal.str("cause"),
        proposal.str("action"),
    )
}

fun Workspace.queueProposalFeedback(
    route: Route,
    job: Record,
    target: ProposalFeedback,
    fields: Map<String, String>,
): Record {
    val current = currentDecision(route, job)
    if (!assignedWork(job, profile.obj("user").id) || proposalFeedback(current.visit) != target)
        throw ServiceError(
            0,
            "The suggestion changed. Review the current visit before sending feedback.",
        )
    val reason = fields[target.reason].orEmpty()
    val note = fields[target.note].orEmpty().trim()
    if (reason !in ProposalFeedback.reasons) throw ServiceError(0, "Choose a reason.")
    if (note.codePointCount(0, note.length) > 1000 || '\u0000' in note)
        throw ServiceError(0, "Check the feedback details. Use up to 1,000 characters.")
    // A queued citation issue must never prevent an urgent safety stop.
    if (
        queue.any { row ->
            val body = row.obj("body")
            val payload = body.obj("payload")
            row.str("resource_id") == route.id &&
                body.str("kind") == "feedback" &&
                payload.int("for_card_seq") == target.seq &&
                payload.str("reason") == reason
        }
    )
        throw ServiceError(0, "Feedback for this reason is already waiting to sync.")
    val row =
        event(
            route.id,
            "feedback",
            obj(
                "for_card_seq" to target.seq,
                "reason" to reason,
                "request_alternative" to false,
                "note" to note.ifBlank { null },
            ),
        )
    val keep = target.remaining(fields)
    enqueue(listOf(row), route.draft, if (keep.isEmpty()) null else Record(keep))
    return row
}

fun FieldModel.sendProposalFeedback(target: ProposalFeedback) {
    val screen = route
    val generation = workspace.epoch
    perform {
        if (
            generation != workspace.epoch ||
                route != screen ||
                proposalFeedback(workspace.displayVisit(record)) != target
        )
            return@perform
        val row = workspace.queueProposalFeedback(screen, currentWork, target, fields)
        fields = target.remaining(fields)
        notice = "Feedback saved on this phone. Waiting to sync."
        finishSave(listOf(row), screen)
    }
}
