package com.ductdelta.mobile

private val triggers =
    setOf("symptom", "reading", "answer", "skip", "correction", "resumed", "conclusion_rejected")

// The job summary and visit log arrive independently. Never lower the
// expected step or borrow a count from another diagnosis.
fun keepingSteps(visit: Record, summary: Record): Record =
    if (
        visit.id.isNotEmpty() &&
            visit.id == summary.id &&
            visit.str("job_id") == summary.str("job_id") &&
            summary.int("step_count") > visit.int("step_count")
    )
        visit.adding(obj("step_count" to summary.int("step_count")))
    else visit

fun missingStep(visit: Record): Boolean {
    if (visit.str("status") !in listOf("active", "concluded") || visit.int("step_count") <= 0)
        return false
    val latest =
        visit
            .rows("events")
            .lastOrNull { it.str("kind") == "step_card" }
            ?.obj("payload")
            ?.int("step_number") ?: 0
    return latest < visit.int("step_count") && !awaitingCheck(visit)
}

fun triggersCheck(row: Record, events: List<Record>): Boolean {
    val payload = row.obj("payload")
    return when (row.str("kind")) {
        "photo" -> payload.int("for_card_seq") > 0
        "transcript" -> {
            val audio =
                events.firstOrNull {
                    it.str("kind") == "audio" && it.int("seq") == payload.int("audio_seq")
                } ?: return false
            val card = audio.obj("payload").int("for_card_seq")
            if (card <= 0 || card >= audio.int("seq") || audio.int("seq") >= row.int("seq"))
                return false
            // A late transcript cannot replace a typed answer or another step.
            events.none {
                if (it.int("seq") <= card || it.int("seq") >= row.int("seq")) return@none false
                when (it.str("kind")) {
                    "photo" -> it.obj("payload").int("for_card_seq") == card
                    "transcript" -> it.obj("payload").int("audio_seq") == audio.int("seq")
                    "note",
                    "audio",
                    "feedback" -> false
                    else -> true
                }
            }
        }
        "feedback" -> payload.flag("request_alternative")
        else -> row.str("kind") in triggers
    }
}

fun awaitingCheck(visit: Record): Boolean {
    val events = visit.rows("events")
    if (visit.str("status") != "active" || events.any(::safetyStop)) return false
    val last =
        events.lastOrNull { row ->
            row.str("kind") !in listOf("photo", "transcript", "note", "audio", "feedback") ||
                triggersCheck(row, events)
        } ?: return false
    return !last.flag("pending") && triggersCheck(last, events)
}

// A proposal and a repair comparison both require an ordered, unstopped log.
internal fun Record.reviewableEvents(): List<Record>? {
    val events = rows("events")
    if (events.size != optJSONArray("events")?.length()) return null
    var previous = 0
    for (row in events) {
        val seq = row.int("seq")
        if (seq <= previous || safetyStop(row)) return null
        previous = seq
    }
    return events
}

fun acceptedProposal(visit: Record): Record? {
    if (visit.str("status") != "concluded") return null
    val events = visit.reviewableEvents() ?: return null
    val last =
        events.lastOrNull {
            it.str("kind") !in listOf("note", "audio", "photo", "transcript", "feedback") ||
                triggersCheck(it, events)
        } ?: return null
    if (last.str("kind") != "conclusion_accepted") return null
    val before = visit.withVisitEvents(events.takeWhile { it !== last })
    val proposal = currentCard(before) ?: return null
    val target = last.obj("payload").int("card_seq")
    if (target <= 0 || target != proposal.int("seq") || proposal.str("kind") != "conclude")
        return null
    return proposal.takeIf { it.obj("conclusion").str("cause").isNotBlank() }
}

fun acceptedCause(visit: Record) = acceptedProposal(visit)?.obj("conclusion")?.str("cause")

fun acceptedIdentity(visit: Record) =
    acceptedProposal(visit)
        ?.let { it.int("seq").toString() + ":" + it.obj("conclusion").str("cause") }
        .orEmpty()

fun progressLabel(stage: String) =
    when (stage) {
        "looking_up_fault_code" -> VisitStrings.findingCode
        "searching_manual" -> VisitStrings.searchingManual
        "reading_pages" -> VisitStrings.readingPages
        "checking_prior_fixes" -> VisitStrings.checkingRepairs
        "checking_asset_history" -> VisitStrings.checkingUnit
        "writing" -> VisitStrings.preparing
        else -> VisitStrings.waiting
    }

fun visitPreview(visit: Record, stage: String): String {
    val events = visit.rows("events")
    val card = currentCard(visit)
    return when {
        events.any(::safetyStop) -> VisitStrings.stopped
        missingStep(visit) -> VisitStrings.nextCheck
        acceptedCause(visit) != null -> VisitStrings.causeConfirmed
        card != null -> VisitStrings.step(card.int("step"), card.str("title"))
        awaitingCheck(visit) -> progressLabel(stage)
        events.any { it.flag("pending") || it.str("kind") == "pending" } -> VisitStrings.pending
        events.isNotEmpty() -> VisitStrings.review
        else -> ""
    }
}

fun waitingForSpeech(visit: Record, card: Int): Boolean {
    val events = visit.rows("events")
    if (currentCard(visit)?.int("seq") != card) return false
    return events.any { row ->
        row.str("kind") == "audio" &&
            row.obj("payload").int("for_card_seq") == card &&
            events.none {
                it.str("kind") == "transcript" &&
                    it.obj("payload").int("audio_seq") == row.int("seq")
            }
    }
}

fun voiceTitle(payload: Record): String {
    val ms = payload.int("duration_ms")
    val label = if (payload.int("for_card_seq") > 0) VoiceStrings.answer else VoiceStrings.note
    if (ms !in 1..120000) return label
    if (ms < 1000) return VoiceStrings.underSecond(label)
    val seconds = (ms + 500) / 1000
    return label + " · " + seconds / 60 + ":" + (seconds % 60).toString().padStart(2, '0')
}
