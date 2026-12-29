package com.ductdelta.mobile

fun visitRecordLabel(status: String, evidence: Boolean = false): String {
    if (evidence) return VisitStrings.evidence
    val label =
        when (status) {
            "active" -> VisitStrings.active
            "abandoned" -> VisitStrings.ended
            "concluded" -> VisitStrings.concluded
            "closed" -> VisitStrings.closed
            else -> return VisitStrings.readOnly
        }
    return VisitStrings.readOnlyTitle(label)
}

// Only display the fields belonging to this kind of visit event. A rejected
// conclusion has free text, while skip and feedback reasons are API codes.
class VisitLogEntry(row: Record, specs: Map<String, UnitSpec>) {
    val title: String
    val text: String
    val note: String

    init {
        val kind = row.str("kind")
        val payload = row.obj("payload")
        title =
            when {
                kind == "audio" -> voiceTitle(payload)
                kind == "conclusion_accepted" && row.flag("pending") -> VisitStrings.accept
                kind == "conclusion_rejected" && row.flag("pending") -> VisitStrings.requestAnother
                else -> VisitStrings.entryTitle(kind)
            }
        note = if (kind in listOf("skip", "feedback", "abandoned")) payload.str("note") else ""
        text =
            when (kind) {
                "symptom",
                "note" -> payload.str("text")
                "photo" -> payload.str("caption")
                "skip",
                "feedback" -> VisitStrings.reason(payload.str("reason"))
                "conclusion_rejected" -> payload.str("reason")
                "abandoned" -> {
                    val reason = payload.str("reason")
                    if (reason == "idle_timeout") VisitStrings.expired else endReason(reason)
                }
                "answer",
                "reading",
                "correction" -> {
                    val result = if (kind == "correction") payload.obj("replacement") else payload
                    val quantity = result.obj("quantity")
                    val unit = quantity.str("unit")
                    val value = quantity.decimalText("value")
                    val reading =
                        if (value.isEmpty()) ""
                        else (value + " " + (specs[unit]?.label ?: unit)).trimEnd()
                    joined(result.str("text"), result.str("choice"), reading)
                }
                else -> ""
            }
    }
}

// Only limit rendering. Safety checks and photo galleries still use the full visit.
class VisitLog(events: List<Record>, limit: Int = BATCH_SIZE) {
    companion object {
        const val BATCH_SIZE = 12
    }

    val indices: List<Int>
    val remaining: Int
    val transcripts: Map<Int, String>

    init {
        val visible = mutableListOf<Int>()
        val words = mutableMapOf<Int, String>()
        var earlier = 0
        for (index in events.indices.reversed()) {
            val row = events[index]
            if (row.str("kind") in listOf("local_safety_stop", "pending")) continue
            if (row.str("kind") == "transcript") {
                // Keep the first transcript for a recording, even after a late duplicate.
                val payload = row.obj("payload")
                words[payload.int("audio_seq")] = payload.str("text")
            } else if (visible.size < limit) visible.add(index)
            else if (earlier == 0 && visible.isNotEmpty() && paired(row, events[visible.last()]))
                visible.add(index)
            else earlier++
        }
        indices = visible
        remaining = earlier
        transcripts = words
    }

    // Don't put a page break between a check, its answer and its correction.
    private fun paired(earlier: Record, later: Record): Boolean {
        val seq = earlier.int("seq")
        if (seq <= 0) return false
        return when (earlier.str("kind")) {
            "step_card" -> {
                val decision =
                    later.str("kind") in listOf("conclusion_accepted", "conclusion_rejected")
                later.obj("payload").int(if (decision) "card_seq" else "for_card_seq") == seq
            }
            "answer",
            "reading" ->
                later.str("kind") == "correction" && later.obj("payload").int("corrects_seq") == seq
            else -> false
        }
    }
}

private val symptomWhitespace = Regex("[\\s\\p{Z}]+")

fun visitSymptomPreview(text: String): String {
    val compact = text.trim().replace(symptomWhitespace, " ")
    if (compact.codePointCount(0, compact.length) <= 96) return compact
    return compact.substring(0, compact.offsetByCodePoints(0, 95)).trimEnd() + "…"
}

// Historical logs keep the original snapshot even if the job has since moved.
class LogEquipment(visit: Record, job: Record, user: String) {
    val label: String
    val changed: Boolean

    init {
        val original = visit.obj("equipment_at_start")
        val asset = job.obj("asset")
        changed =
            original.id.isNotEmpty() &&
                job.id.isNotEmpty() &&
                job.id == visit.str("job_id") &&
                job.str("asset_id") != original.id
        label =
            when {
                original.equipment.isNotEmpty() -> VisitStrings.originalUnit(original.equipment)
                visit.str("status") == "active" &&
                    job.obj("session").str("status") == "active" &&
                    visitWritable(job, visit, user, emptyList()) &&
                    asset.id.isNotEmpty() &&
                    asset.id == job.str("asset_id") &&
                    asset.equipment.isNotEmpty() -> VisitStrings.currentUnit(asset.equipment)
                else -> VisitStrings.missingOriginal
            }
    }
}
