package com.ductdelta.mobile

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
            "step_card" -> later.obj("payload").int("for_card_seq") == seq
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
