package com.ductdelta.mobile

data class EarlierReading(
    val step: Int,
    val title: String,
    val value: String,
    val unit: String,
    val recorded: String,
    val recordedUnit: String,
    private val resultID: String,
    val removal: DraftRemoval,
) {
    override fun toString() = "EarlierReading"
}

fun Workspace.discardEarlierReading(
    review: EarlierReading,
    route: Route,
    job: Record,
    visit: Record,
) {
    val current = currentDecision(Route(Page.VISIT, route.id, route.context), job)
    if (
        earlierReading(route, job, visit) != review ||
            earlierReading(route, current.job, current.visit) != review
    )
        throw ServiceError(0, DraftStrings.readingChanged)
    discardDraft(review.removal)
}

fun Workspace.earlierReading(route: Route, job: Record, visit: Record): EarlierReading? {
    val draft = drafts.obj(route.draft)
    if (
        job.id != route.context ||
            job.obj("asset").id.isEmpty() ||
            job.obj("asset").id != job.str("asset_id") ||
            !visitWritable(job, visit, profile.obj("user").id, queue)
    )
        return null
    val card = savedStep(route, draft, visit) ?: return null
    val removal = draftRemoval(route.draft) ?: return null
    val events = displayVisit(visit).rows("events")
    if (
        events.any(::safetyStop) ||
            events.zipWithNext().any { (a, b) -> a.int("seq") >= b.int("seq") }
    )
        return null

    // Only the selected check can supply a result. A later check can
    // have the same target and units, and an earlier result can be corrected.
    val original =
        events.singleOrNull {
            it.str("kind") in listOf("reading", "skip", "answer") &&
                it.obj("payload").int("for_card_seq") == route.version
        } ?: return null
    if (original.int("seq") <= route.version || original.id.isEmpty() || original.flag("pending"))
        return null
    val corrections =
        events.filter {
            val payload = it.obj("payload")
            it.str("kind") == "correction" &&
                (payload.int("corrects_seq") == original.int("seq") ||
                    payload.str("corrects_event_id") == original.id)
        }
    if (corrections.any { it.flag("pending") || it.int("seq") <= original.int("seq") }) return null
    val result = latestResult(listOf(original) + corrections)
    val skipped = original.str("kind") == "skip" && corrections.isEmpty()
    if (
        !skipped &&
            (result?.value == null ||
                convertReading(0.0, result.unit, card.obj("expected").str("unit")) == null)
    )
        return null
    return EarlierReading(
        card.int("step"),
        card.str("title"),
        draft.str("reading"),
        draft.str("unit"),
        result?.text ?: DraftStrings.skipped,
        result?.unit.orEmpty(),
        result?.id ?: original.id,
        removal,
    )
}
