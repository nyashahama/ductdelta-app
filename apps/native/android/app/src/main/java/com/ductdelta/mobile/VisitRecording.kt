package com.ductdelta.mobile

// The microphone may stay open across a refresh. A note follows the visit,
// but an answer also belongs to the particular instruction on screen.
data class VisitRecording(val visit: VisitTools, val seq: Int?, private val step: String?)

fun recording(target: VisitTools?, session: Record, seq: Int? = null): VisitRecording? {
    if (target == null || target.id != session.id) return null
    if (seq == null) return VisitRecording(target, null, null)
    val row = session.rows("events").lastOrNull { it.str("kind") == "step_card" } ?: return null
    if (row.int("seq") != seq || row.id.isEmpty() || row.flag("pending")) return null
    return VisitRecording(target, seq, row.id)
}

fun Workspace.commitRecording(
    take: VisitRecording,
    route: Route,
    job: Record,
    fields: Map<String, String>,
    bytes: ByteArray,
    duration: Int,
): Record {
    fun changed(): Nothing = throw ServiceError(0, VoiceStrings.changed)
    if (take.visit.epoch != epoch || duration !in 500..60000) changed()
    val current = currentDecision(route, job)
    val visit = current.visit
    val target = visitTools(route, current.job, visit, profile.obj("user").id, queue, epoch)
    if (recording(target, visit, take.seq) != take) changed()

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

fun FieldModel.saveRecording(take: VisitRecording, bytes: ByteArray, duration: Int) {
    if (visitTarget != take.visit) return
    perform {
        if (visitTarget != take.visit) throw ServiceError(0, VoiceStrings.changed)
        val row = workspace.commitRecording(take, route, currentWork, fields, bytes, duration)
        clearForm()
        finishSave(listOf(row), route)
    }
}
