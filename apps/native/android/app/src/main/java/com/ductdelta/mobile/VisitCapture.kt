package com.ductdelta.mobile

// The camera or microphone may stay open across a refresh. A note follows the visit,
// but an answer also belongs to the particular instruction on screen.
data class VisitCapture(val visit: VisitTools, val seq: Int?, private val step: String?)

fun visitCapture(target: VisitTools?, session: Record, seq: Int? = null): VisitCapture? {
    if (target == null || target.id != session.id) return null
    if (seq == null) return VisitCapture(target, null, null)
    return VisitCapture(target, seq, stepEventID(session, seq) ?: return null)
}

fun Workspace.commitRecording(
    take: VisitCapture,
    route: Route,
    job: Record,
    fields: Map<String, String>,
    bytes: ByteArray,
    duration: Int,
): Record {
    fun changed(): Nothing = throw ServiceError(0, VoiceStrings.changed)
    val current = visitForEntry(take.visit, route, job)
    val visit = current.visit
    if (duration !in 500..60000 || visitCapture(take.visit, visit, take.seq) != take) changed()

    val details = obj("duration_ms" to duration)
    val seq = take.seq
    if (seq != null) {
        val card = currentCard(visit)
        if (
            current.job.obj("session").str("status") != "active" ||
                visit.str("status") != "active" ||
                missingStep(visit) ||
                card?.int("seq") != seq ||
                card.str("kind") !in listOf("ask", "inspect") ||
                waitingForSpeech(visit, seq)
        )
            changed()
        details.put("for_card_seq", seq)
    }
    return attach(route.id, bytes, "audio", details, route.draft, fields)
}

fun FieldModel.saveRecording(take: VisitCapture, bytes: ByteArray, duration: Int) {
    if (visitTarget != take.visit) return
    perform {
        if (visitTarget != take.visit) throw ServiceError(0, VoiceStrings.changed)
        val row = workspace.commitRecording(take, route, currentWork, fields, bytes, duration)
        clearForm()
        finishSave(listOf(row), route)
    }
}
