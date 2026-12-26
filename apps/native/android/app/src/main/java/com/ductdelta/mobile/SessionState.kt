package com.ductdelta.mobile

import org.json.JSONArray

private val triggers = setOf("symptom","reading","answer","skip","correction","resumed","conclusion_rejected")
fun triggersCheck(row:Record, events:List<Record>):Boolean {
    val payload = row.obj("payload")
    return when (row.str("kind")) {
        "photo" -> payload.int("for_card_seq") > 0
        "transcript" -> {
            val audio = events.firstOrNull { it.str("kind") == "audio" && it.int("seq") == payload.int("audio_seq") } ?: return false
            val card = audio.obj("payload").int("for_card_seq")
            if (card <= 0 || card >= audio.int("seq") || audio.int("seq") >= row.int("seq")) return false
            // A late transcript cannot replace a typed answer or another step.
            events.none {
                if (it.int("seq") <= card || it.int("seq") >= row.int("seq")) return@none false
                when (it.str("kind")) {
                    "photo" -> it.obj("payload").int("for_card_seq") == card
                    "transcript" -> it.obj("payload").int("audio_seq") == audio.int("seq")
                    "note","audio","feedback" -> false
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
    val last = events.lastOrNull { row ->
        row.str("kind") !in listOf("photo","transcript","note","audio","feedback") || triggersCheck(row,events)
    } ?: return false
    return !last.flag("pending") && triggersCheck(last,events)
}

fun acceptedCause(visit: Record): String? {
    val events = visit.rows("events")
    if (visit.str("status") != "concluded" || events.any(::safetyStop)) return null
    val last = events.lastOrNull { it.str("kind") !in listOf("note","audio","photo","transcript") } ?: return null
    if (last.str("kind") != "conclusion_accepted") return null
    val before = visit.adding(obj("events" to JSONArray(events.takeWhile { it !== last })))
    val proposal = currentCard(before) ?: return null
    val target = last.obj("payload").int("card_seq")
    if (target <= 0 || target != proposal.int("seq") || proposal.str("kind") != "conclude") return null
    return proposal.obj("conclusion").str("cause").takeIf { it.isNotBlank() }
}

fun progressLabel(stage: String) = when (stage) {
    "looking_up_fault_code" -> "Looking up the fault code…"
    "searching_manual" -> "Searching the manual…"
    "reading_pages" -> "Reading reference pages…"
    "checking_prior_fixes" -> "Checking prior repairs…"
    "checking_asset_history" -> "Checking unit history…"
    "writing" -> "Preparing the next check…"
    else -> "Waiting for the next check…"
}

fun visitPreview(visit:Record,stage:String):String {
    val events = visit.rows("events")
    val card = currentCard(visit)
    return when {
        events.any(::safetyStop) -> "Safety stop · Consult your lead"
        acceptedCause(visit) != null -> "Cause confirmed"
        card != null -> "Step ${card.int("step")} · ${card.str("title")}"
        awaitingCheck(visit) -> progressLabel(stage)
        events.any { it.flag("pending") || it.str("kind") == "pending" } -> "Waiting to sync"
        events.isNotEmpty() -> "Open visit to review"
        else -> ""
    }
}

fun waitingForSpeech(visit:Record,card:Int):Boolean {
    val events = visit.rows("events")
    if (currentCard(visit)?.int("seq") != card) return false
    return events.any { row ->
        row.str("kind") == "audio" && row.obj("payload").int("for_card_seq") == card &&
            events.none { it.str("kind") == "transcript" && it.obj("payload").int("audio_seq") == row.int("seq") }
    }
}

fun voiceTitle(payload:Record):String {
    val seconds = (payload.int("duration_ms")/1000).coerceAtLeast(0)
    return (if (payload.int("for_card_seq") > 0) "Voice answer" else "Voice note") + " · " +
        seconds/60 + ":" + (seconds%60).toString().padStart(2,'0')
}
