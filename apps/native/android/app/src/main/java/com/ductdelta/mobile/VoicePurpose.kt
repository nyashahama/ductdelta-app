package com.ductdelta.mobile

// The microphone has the same gesture in three places, with different outcomes.
enum class VoicePurpose(val subject: String, private val verb: String, val commit: String) {
    SYMPTOM("symptom", "transcribe", "Transcribe recording"),
    ANSWER("voice answer", "send", "Send recording"),
    NOTE("voice note", "save", "Save voice note");

    val hint
        get() = "Tap to record hands-free. When holding, release to $verb or slide away to cancel."

    fun recording(held: Boolean) = if (held) "Release to $verb" else "Stop and $verb"
}
