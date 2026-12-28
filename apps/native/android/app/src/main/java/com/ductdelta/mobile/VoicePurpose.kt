package com.ductdelta.mobile

// The microphone has the same gesture in three places, with different outcomes.
enum class VoicePurpose(val subject: String, private val verb: String, val commit: String) {
    SYMPTOM(VoiceStrings.symptom, VoiceStrings.transcribeVerb, VoiceStrings.transcribe),
    ANSWER(VoiceStrings.answerLabel, VoiceStrings.sendVerb, VoiceStrings.send),
    NOTE(VoiceStrings.noteLabel, VoiceStrings.saveVerb, VoiceStrings.save);

    val hint
        get() = VoiceStrings.hint(verb)

    fun recording(held: Boolean) = if (held) VoiceStrings.release(verb) else VoiceStrings.stop(verb)
}
