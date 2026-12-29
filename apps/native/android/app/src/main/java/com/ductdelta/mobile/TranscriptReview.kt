package com.ductdelta.mobile

/** A transcription is a proposal. Keep both editors until a valid choice is saved. */
class TranscriptReview(reported: String, private val fields: Map<String, String>) {
    private val current = IssueEntry(reported, fields["symptom"])
    private val words = fields["transcript"].orEmpty().trim()
    private val audio = fields["pendingAudio"].orEmpty().trim()
    private val length = words.codePointCount(0, words.length)
    private val combined = current.symptom + "\n" + words
    val offersAppend = current.symptom.isNotEmpty() && current.symptom != words
    val canUse = audio.isNotEmpty() && words.isNotEmpty() && length <= 4000
    val canAppend = offersAppend && canUse && combined.codePointCount(0, combined.length) <= 4000

    val replacePrompt: String?
        get() =
            if (canUse && offersAppend && current.changed)
                VoiceStrings.replace(visitSymptomPreview(words))
            else null

    val warning: String?
        get() =
            when {
                audio.isEmpty() -> VoiceStrings.retry
                words.isEmpty() -> VoiceStrings.missingText
                length > 4000 -> VoiceStrings.limit
                offersAppend && !canAppend -> VoiceStrings.combinedLimit
                else -> null
            }

    fun approve(append: Boolean, confirmed: Boolean = false): Map<String, String>? {
        if (append && !canAppend) return null
        if (!append && (!canUse || (!confirmed && replacePrompt != null))) return null
        return fields - setOf("transcript", "pendingAudio") +
            mapOf("symptom" to (if (append) combined else words), "issueAudio" to audio)
    }
}

val FieldModel.transcriptReview
    get() = TranscriptReview(record.str("reported_fault"), fields)
