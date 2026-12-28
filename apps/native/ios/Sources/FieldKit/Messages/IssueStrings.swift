enum IssueStrings {
    static let tooMany = "Review your photos. You can attach up to 10."
    static let attachmentMissing = "Attachment unavailable. Remove it or capture it again."
    static let noWords = "No words transcribed. Try again or type the symptom."
    static let tooLong = "Enter a symptom of up to 4,000 characters."
    static let reviewRecording = "Review or discard the recording first."
    static let preparing = "Preparing recording"
    static let checkAttachments = "Check these attachments and try again."
    static let reviewVisit = "Review the visit and the unsent issue before continuing."
    static let addObservations = "Add new observations to visit"
    static let changed = "The unit or job changed. Review the work order."
    static let unverified =
        "There’s no matching manual. Suggested checks are unverified. Check the model and use verified references only."
    static let checkVisit = "Review the current visit before continuing."
    static let reload = "Reload visit"
    static let started = "Diagnosis already started"
    static let compare = "Compare the original issue with your unsent observations below."
    static let observation = "Your observation"
    static let confirm = "Confirm the symptom"
    static let describe = "Describe what you noticed"
    static let useReported = "Use reported issue"
    static let reviewTranscript = "Review transcription"
    static let approvedOnly = "Only approved words can be added to this visit."
    static let reviewAudio =
        "Review the words before you attach the recording. You can keep the text and remove the audio."
    static let append = "Append to symptom"
    static let replace = "Replace symptom"
    static let useTranscript = "Use transcription"
    static let saved =
        "Recording saved on this phone. Retry to get a transcript, or discard it and type the issue."
    static let retry = "Retry transcription"
    static let discard = "Discard recording and type"
    static let textOnly = "Only the reviewed text can be added to an existing visit."
    static let attachAudio = "Reviewed audio will be attached to the symptom."
    static let removeAudio = "Remove audio and keep text"
    static let missingPhoto = "This draft photo is unavailable. Remove it and choose another."
    static let continueWithoutAdding = "Continue without adding"
    static let discardQuestion = "Discard this unsent issue and its photos?"
    static let repairTextOnly =
        "A repair without diagnosis uses the text only. Your photos and recording stay in this draft."
    static let closeWithoutDiagnosis = "Close without diagnosis"
    static let replaceSymptom =
        "Replace the symptom in the saved repair draft? Other report fields will stay as entered."

    static func sendingPhoto(_ index: Int, _ total: Int) -> String {
        "Sending photo \(index) of \(total)"
    }

    static func photo(_ index: Int, _ total: Int) -> String {
        "Photo \(index) of \(total)"
    }

    static func removePhoto(_ number: Int) -> String {
        "Remove photo \(number)"
    }

    static func replaceText(_ issue: String) -> String {
        "Replace your text with the issue from the work order?\n\n\(issue)"
    }
}
