package com.ductdelta.mobile

import java.io.IOException

// Pin both typed and recorded answers to a delivered instruction.
fun stepEventID(visit: Record, seq: Int): String? {
    val step = visit.rows("events").lastOrNull { it.str("kind") == "step_card" } ?: return null
    if (step.int("seq") != seq || step.id.isBlank() || step.flag("pending")) return null
    return step.id
}

// The event belongs to the rendered control. Replay or another phone can
// update the saved visit between the last frame and the technician's tap.
class StepEntry(val screen: Route, val epoch: Long, visit: Record, private val sequence: Int) {
    private val eventID = stepEventID(visit, sequence)

    sealed interface Value
    class Reading(val digits: String, val unit: String, val confirmed: Boolean) : Value
    class Choice(val choice: String) : Value
    class Text(val text: String) : Value

    fun response(
        input: Value,
        current: Record,
        fields: Map<String, String>,
        specs: Map<String, UnitSpec>,
    ): Record? {
        if (
            current.id != screen.id ||
                current.str("job_id") != screen.context ||
                current.str("status") != "active"
        )
            return null
        val card = currentCard(current) ?: return null
        if (card.int("seq") != sequence || eventID == null || stepEventID(current, sequence) != eventID)
            return null
        val kind = card.str("kind")
        val payload = obj("for_card_seq" to sequence)
        when (input) {
            is Reading -> {
                if (
                    screen.page != Page.READING ||
                        screen.version != sequence ||
                        kind != "test" ||
                        fields["reading"]?.trim() != input.digits ||
                        fields["unit"]?.trim() != input.unit
                )
                    return null
                val spec = meterUnits(card.obj("expected").str("unit"), specs)[input.unit] ?: return null
                val value = spec.parse(input.digits) ?: return null
                if ((value !in spec.normal) != input.confirmed) return null
                payload.put("quantity", obj("unit" to input.unit, "value" to value))
                payload.put("confirmed_out_of_range", input.confirmed)
                return event(screen.id, "reading", payload)
            }
            is Choice -> {
                if (input.choice !in card.strings("choices")) return null
                payload.put("choice", input.choice)
            }
            is Text -> {
                if (fields["answer-$sequence"]?.trim() != input.text || !VisitText(input.text).enabled)
                    return null
                payload.put("text", input.text)
            }
        }
        if (screen.page != Page.VISIT || kind !in listOf("ask", "inspect")) return null
        return event(screen.id, "answer", payload)
    }
}

fun FieldModel.submitStep(entry: StepEntry, value: StepEntry.Value) = perform {
    if (route != entry.screen || workspace.epoch != entry.epoch || draftWriteFailed) return@perform
    val visit = Route(Page.VISIT, route.id, route.context)
    val current =
        try {
            workspace.currentDecision(visit, currentWork)
        } catch (error: IOException) {
            record = obj()
            flush()
            throw error
        }
    val row = entry.response(value, current.visit, fields, specs)
    if (row == null) {
        // Let the existing comparison or safety screen take over immediately.
        val log = workspace.cached(route.path)
        record = keepingSteps(log, current.job.obj("session")).adding(obj("saved" to true))
        if (!flush()) return@perform
        throw ServiceError(0, VisitStrings.changedBeforeSubmit)
    }
    save(listOf(row), visit)
}
