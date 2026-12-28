package com.ductdelta.mobile

object IssueStrings {
    const val tooMany = "Review your photos. You can attach up to 10."
    const val attachmentMissing = "Attachment unavailable. Remove it or capture it again."
    const val noWords = "No words transcribed. Try again or type the symptom."
    const val tooLong = "Enter a symptom of up to 4,000 characters."
    const val reviewRecording = "Review or discard the recording first."
    const val preparing = "Preparing recording"
    const val checkAttachments = "Check these attachments and try again."
    const val reviewVisit = "Review the visit and the unsent issue before continuing."
    const val addObservations = "Add new observations to visit"
    const val changed = "The unit or job changed. Review the work order."
    const val unverified =
        "There’s no matching manual. Suggested checks are unverified. Check the model and use verified references only."
    const val checkVisit = "Review the current visit before continuing."
    const val reload = "Reload visit"
    const val started = "Diagnosis already started"
    const val compare = "Compare the original issue with your unsent observations below."
    const val observation = "Your observation"
    const val confirm = "Confirm the symptom"
    const val describe = "Describe what you noticed"
    const val useReported = "Use reported issue"
    const val reviewTranscript = "Review transcription"
    const val approvedOnly = "Only approved words can be added to this visit."
    const val reviewAudio =
        "Review the words before you attach the recording. You can keep the text and remove the audio."
    const val append = "Append to symptom"
    const val replace = "Replace symptom"
    const val useTranscript = "Use transcription"
    const val saved =
        "Recording saved on this phone. Retry to get a transcript, or discard it and type the issue."
    const val retry = "Retry transcription"
    const val discard = "Discard recording and type"
    const val textOnly = "Only the reviewed text can be added to an existing visit."
    const val attachAudio = "Reviewed audio will be attached to the symptom."
    const val removeAudio = "Remove audio and keep text"
    const val missingPhoto = "This draft photo is unavailable. Remove it and choose another."
    const val continueWithoutAdding = "Continue without adding"
    const val discardQuestion = "Discard this unsent issue and its photos?"
    const val addToVisit = "Add to visit"
    const val repairTextOnly =
        "A repair without diagnosis uses the text only. Your photos and recording stay in this draft."
    const val closeWithoutDiagnosis = "Close without diagnosis"
    const val replaceSymptom =
        "Replace the symptom in the saved repair draft? Other report fields will stay as entered."

    fun sendingPhoto(index: Int, total: Int) = "Sending photo $index of $total"

    fun photo(index: Int, total: Int) = "Photo $index of $total"

    fun removePhoto(number: Int) = "Remove photo $number"

    fun replaceText(issue: String) =
        "Replace your text with the issue from the work order?\n\n$issue"
}
