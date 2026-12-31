package com.ductdelta.mobile

import java.util.UUID

enum class TakeEnd {
    RELEASE,
    SEND,
    LIMIT,
    CANCEL,
    INTERRUPT,
}

enum class TakeResult {
    REVIEW,
    SUBMIT,
    DISCARD,
    INTERRUPTED,
}

// A permission dialog can outlive the touch, screen or microphone request.
class VoiceGate {
    private var current: UUID? = null
    var held = false
        private set

    fun begin(held: Boolean): UUID {
        val id = UUID.randomUUID()
        current = id
        this.held = held
        return id
    }

    fun canStart(id: UUID, active: Boolean) = current == id && active

    fun cancel() {
        current = null
        held = false
    }

    fun finish(id: UUID, reason: TakeEnd, recording: Boolean = true): TakeResult {
        if (current != id) return TakeResult.DISCARD
        val result =
            when (reason) {
                TakeEnd.CANCEL -> TakeResult.DISCARD
                TakeEnd.INTERRUPT -> TakeResult.INTERRUPTED
                TakeEnd.LIMIT -> TakeResult.REVIEW
                TakeEnd.RELEASE -> if (held) TakeResult.SUBMIT else TakeResult.DISCARD
                TakeEnd.SEND -> TakeResult.SUBMIT
            }
        cancel()
        // Release, Send or the limit can beat the recorder's interruption callback.
        return if (!recording && reason != TakeEnd.CANCEL) TakeResult.INTERRUPTED else result
    }
}

fun remainingVisitFields(fields: Map<String, String>, row: Record): Map<String, String> {
    val body = row.obj("body")
    val payload = body.obj("payload")
    val next = fields.toMutableMap()
    when (body.str("kind")) {
        "audio" -> Unit
        "photo" -> if (payload.str("caption").isNotBlank()) next.remove("note")
        "note" -> next.remove(row.str("input").ifEmpty { "note" })
        "answer" -> {
            val key = "answer-" + payload.int("for_card_seq")
            if (next[key]?.trim() == payload.str("text")) next.remove(key)
        }
        "feedback",
        "skip" -> {
            val draft = StepDraft(payload.int("for_card_seq"))
            next.remove(if (body.str("kind") == "skip") draft.skip else draft.feedback)
            next.remove(draft.details)
        }
        "correction" -> {
            val result = payload.str("expected_result_id")
            next.remove("correct-" + result)
            next.remove("unit-correct-" + result)
        }
        else -> {
            if (row.str("path").endsWith("/conclusion") && body.str("decision") == "reject") {
                next.remove(StepDraft(body.int("card_seq")).rejection)
            }
            if (row.str("path").endsWith("/abandon")) return emptyMap()
        }
    }
    return next.filterValues { it.isNotBlank() }
}
