package com.ductdelta.mobile

object VoiceStrings {
    const val symptom = "symptom"
    const val transcribeVerb = "transcribe"
    const val sendVerb = "send"
    const val saveVerb = "save"
    const val answer = "Voice answer"
    const val note = "Voice note"
    const val retry = "Retry transcription to confirm the recording."
    const val missingText = "Enter the words to use or discard the recording."
    const val limit = "Shorten the transcription to 4,000 characters."
    const val combinedLimit =
        "Together these exceed 4,000 characters. Shorten either field to append the words."
    const val preparing = "Preparing microphone…"
    const val discard = "Discard recording"
    const val denied = "Microphone access is off. You can type instead."
    const val settings = "Open Settings"
    const val continueWithout = "Continue without voice"
    const val cancel = "Cancel recording"
    const val notAvailable = "Recording unavailable. You can type instead."
    const val noMicrophone = "Microphone unavailable. You can type instead."
    const val interrupted = "Recording interrupted. No audio was sent. Try again or type instead."
    const val changed = "Recording wasn’t saved. Check the visit and record again."
    const val tooShort = "Recording too short or interrupted. Try again or type instead."
    const val handsFree = "Start hands-free recording"
    const val answerLabel = "voice answer"
    const val noteLabel = "voice note"
    const val transcribe = "Transcribe recording"
    const val send = "Send recording"
    const val save = "Save voice note"

    fun record(subject: String) = "Record $subject"

    fun recording(subject: String, elapsed: Int, action: String) =
        "Recording $subject · $elapsed of 59 seconds. $action."

    fun release(action: String) = "Release to $action"

    fun stop(action: String) = "Stop and $action"

    fun hint(action: String) =
        "Tap to record hands-free. When holding, release to $action or slide away to cancel."

    fun underSecond(label: String) = "$label · Under 1 s"

    fun replace(text: String) = "Replace your observation with this transcription?\n\n$text"

    fun choose(subject: String) = "Recording ready. Choose what to do with your $subject."
}
