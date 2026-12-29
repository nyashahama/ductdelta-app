enum VisitStrings {
    static let expired = "Ended after 7 days without activity"
    static let changed = "The visit or assignment changed. Check the work order and try again."
    static let reasonRequired = "Enter a reason to continue."
    static let decisionSaved = "Decision saved on this phone. Waiting to sync."
    static let recordingInterrupted =
        "A diagnosis started while you were recording. The recording wasn’t added. Review the typed issue and any photos."
    static let inactive = "This diagnosis is no longer active. Review the work order."
    static let diagnosisChanged = "The diagnosis changed. Review the work order."
    static let suggestionChanged = "The suggestion changed. Review the current visit before sending feedback."
    static let feedbackLimit = "Check the feedback details. Use up to 1,000 characters."
    static let duplicateFeedback = "Feedback for this reason is already waiting to sync."
    static let feedbackSaved = "Feedback saved on this phone. Waiting to sync."
    static let findingCode = "Looking up the fault code…"
    static let searchingManual = "Searching the manual…"
    static let readingPages = "Reading reference pages…"
    static let checkingRepairs = "Checking prior repairs…"
    static let checkingUnit = "Checking unit history…"
    static let preparing = "Preparing the next check…"
    static let waiting = "Waiting for the next check…"
    static let stopped = "Safety stop · Consult your lead"
    static let nextCheck = "Update visit · New check available"
    static let review = "Open visit to review"
    static let changedBeforeSubmit = "The check or details changed. Review the visit before submitting."
    static let detailsLimit = "Check the details. Use up to 1,000 characters."
    static let skip = "Skip"
    static let feedback = "Feedback"
    static let details = "Details"
    static let rejectReason = "Reason for rejecting"
    static let proposalFeedback = "Proposal feedback"
    static let proposalDetails = "Proposal details"
    static let symptomCopied = "Symptom copied"
    static let copyFailed = "Couldn’t copy the symptom. Try again."
    static let copySymptom = "Copy symptom"
    static let showFull = "Show full symptom"
    static let showLess = "Show less"
    static let localDraft = "Draft on this phone"
    static let recorded = "Recorded on the visit"
    static let discardInfo = "Your draft hasn’t been sent. Discarding it leaves the recorded response unchanged."
    static let view = "View visit"
    static let confirmDiscard = "Remove this reading from this phone? The recorded response stays on the visit."
    static let wrongJob = "This visit doesn’t match the job. Return to the work order."
    static let checkChanged = "The check changed. Update the visit to check for a recorded response."
    static let update = "Update visit"
    static let unitChanged = "The equipment on this job has changed since diagnosis."
    static let safetyStop = "Safety stop. Do not perform this check. Consult your lead."
    static let safetyAttention = "Review the safety report in Sync."
    static let safetyAwaiting = "Safety report awaiting confirmation."
    static let safetyWaiting = "Safety report waiting to send."
    static let safetyRecorded = "Safety report recorded on this visit."
    static let safetyHeld = "This phone kept the stop. Delivery is unconfirmed."
    static let missingStep = "A newer check is missing. Update this visit before following instructions."
    static let causeConfirmed = "Cause confirmed"
    static let recordWork = "Record the work you completed and how you checked the result."
    static let waitingSync = "Waiting to sync this visit."
    static let paused =
        "Guidance paused. There’s no verified next check. Consult your lead or record your own findings."
    static let tryAgain = "Try guidance again"
    static let end = "End diagnosis"
    static let notes = "Visit notes"
    static let observation = "Observation"
    static let noteHint = "Add a private visit note"
    static let saveNote = "Save note"
    static let earlierAnswer = "Unsent answer · Earlier step"
    static let unsentAnswer = "The step changed. Your text has not been sent."
    static let saveAsNote = "Save as visit note"
    static let dismissAnswer = "Dismiss unsent answer"
    static let ended = "Diagnosis ended"
    static let pending = "Waiting to sync"
    static let awaitingTranscript = "Waiting for transcription."
    static let transcriptFailed = "Transcript unavailable."
    static let withheld = "Guidance withheld"
    static let expected = "Expected"
    static let proposal = "Proposed cause"
    static let accept = "Accept cause"
    static let confirmFinding =
        "Confirm your finding. Work performed and service checks must be entered separately."
    static let explain = "If you disagree, explain why"
    static let reject = "Reject and continue"
    static let reading = "Enter reading"
    static let voiceSaved = "Voice answer saved. You can type instead while transcription is pending."
    static let type = "Type answer"
    static let answer = "Your answer"
    static let quickAnswer = "Tap an answer to submit"
    static let submit = "Submit answer"
    static let skipOrReport = "Skip or report a concern"
    static let skipMode = "Skip this check"
    static let reportMode = "Report a concern"
    static let skipQuestion = "Why can’t you do this check?"
    static let reportQuestion = "What’s wrong with the guidance?"
    static let stopDetail =
        "Guidance stops for this visit. No lead is notified. You can add notes or ask a lead."
    static let reference = "Verified reference"
    static let causes = "Possible causes"
    static let reportProblem = "Report a problem or safety risk"
    static let reasonHint = "Choose a reason. An unsafe suggestion stops guided checks for this visit."
    static let optionalDetails = "Details (optional)"
    static let detailsHint = "Up to 1,000 characters"
    static let stopAndReport = "Stop and report safety concern"
    static let sendFeedback = "Send feedback"
    static let unsafe = "Stop and skip unsafe check"
    static let skipCheck = "Skip check"
    static let requestAnother = "Request another check"
    static let unknownDetails = "Unsent details · Unknown step"
    static let earlierDetails = "Unsent details · Earlier step"
    static let dismissDetails = "Dismiss unsent details"
    static let evidence = "Latest synced evidence · Read only"
    static let active = "Diagnosis active"
    static let concluded = "Diagnosis concluded"
    static let closed = "Visit closed"
    static let readOnly = "Read only"
    static let missingOriginal = "Original equipment details unavailable."
    static let note = "Visit note"
    static let closeNote = "Close note"
    static let observationHint = "What did you notice?"
    static let noteInfo = "Closing keeps this draft on your phone. Saved notes appear in the visit log."
    static let noteTitle = "Note"
    static let more = "More actions"
    static let actions = "Visit actions"
    static let closeActions = "Close actions"
    static let addNote = "Add note"
    static let noteLimit = "Use up to 4,000 characters."
    static let checkNote = "Review the visit and note before saving."
    static let jobChanged = "The job changed. Refresh this visit."
    static let offline = "Waiting for a connection to check the latest evidence."
    static let checkConnection = "Check connection"
    static let working = "Still working in the background. Refresh to check again, or add a note or photo below."
    static let refresh = "Refresh visit"
    static let stopWaiting = "Stop waiting"

    static func step(_ number: Int, _ title: String) -> String {
        "Step \(number) · \(title)"
    }

    static func earlierEntries(_ count: Int) -> String {
        "Show earlier entries (\(count) remaining)"
    }

    static func stepTitle(_ number: Int, _ kind: String) -> String {
        "Step \(number)  /  \(kind)"
    }

    static func steps(_ count: Int) -> String {
        count == 1 ? "1 step" : "\(count) steps"
    }

    static func answered(_ number: Int) -> String {
        "Step \(number) · Already answered"
    }

    static func viewGroup(_ group: String) -> String {
        "View \(group)"
    }

    static func readOnlyTitle(_ label: String) -> String {
        "\(label) · Read only"
    }

    static func originalUnit(_ equipment: String) -> String {
        "At diagnosis · \(equipment)"
    }

    static func currentUnit(_ equipment: String) -> String {
        "Current unit · \(equipment)"
    }

    static func reason(_ code: String) -> String {
        switch code {
        case "unsafe": return "Not safe to do"
        case "no_access": return "Can’t reach it"
        case "no_tool": return "Don’t have the tool"
        case "not_applicable": return "Doesn’t apply to this unit"
        case "wrong_unit_type": return "Wrong for this type of unit"
        case "already_checked": return "Already checked this"
        case "unsafe_suggestion": return "Unsafe suggestion"
        case "inaccurate_citation": return "Source does not say that"
        case "other": return "Something else"
        default: return ""
        }
    }

    static func entryTitle(_ kind: String) -> String {
        switch kind {
        case "symptom": return ReportStrings.symptom
        case "note": return noteTitle
        case "reading": return CommonStrings.reading
        case "answer": return CommonStrings.answer
        case "skip": return skip
        case "correction": return "Correction"
        case "feedback": return feedback
        case "photo": return "Photo"
        case "step_card": return "Step"
        case "superseded_card": return "Replaced step"
        case "conclusion_rejected": return "Requested another check"
        case "conclusion_accepted": return causeConfirmed
        case "abandoned": return ended
        case "resumed": return "Diagnosis resumed"
        case "error": return "Guidance unavailable"
        default: return "Visit entry"
        }
    }

    static func stepKind(_ kind: String) -> String {
        switch kind {
        case "test": return "Test"
        case "ask": return "Ask"
        case "inspect": return "Inspect"
        case "conclude": return "Conclude"
        default: return "Check"
        }
    }
}
