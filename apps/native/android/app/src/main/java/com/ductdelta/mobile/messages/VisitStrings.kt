package com.ductdelta.mobile

object VisitStrings {
    const val expired = "Ended after 7 days without activity"
    const val changed = "The visit or assignment changed. Check the work order and try again."
    const val reasonRequired = "Enter a reason to continue."
    const val decisionSaved = "Decision saved on this phone. Waiting to sync."
    const val reviewSync = "Review the visit in Sync."
    const val recordingInterrupted =
        "A diagnosis started while you were recording. The recording wasn’t added. Review the typed issue and any photos."
    const val inactive = "This diagnosis is no longer active. Review the work order."
    const val diagnosisChanged = "The diagnosis changed. Review the work order."
    const val suggestionChanged =
        "The suggestion changed. Review the current visit before sending feedback."
    const val feedbackLimit = "Check the feedback details. Use up to 1,000 characters."
    const val duplicateFeedback = "Feedback for this reason is already waiting to sync."
    const val feedbackSaved = "Feedback saved on this phone. Waiting to sync."
    const val findingCode = "Looking up the fault code…"
    const val searchingManual = "Searching the manual…"
    const val readingPages = "Reading reference pages…"
    const val checkingRepairs = "Checking prior repairs…"
    const val checkingUnit = "Checking unit history…"
    const val preparing = "Preparing the next check…"
    const val waiting = "Waiting for the next check…"
    const val stopped = "Safety stop · Consult your lead"
    const val nextCheck = "Update visit · New check available"
    const val review = "Open visit to review"
    const val changedBeforeSubmit =
        "The check or details changed. Review the visit before submitting."
    const val detailsLimit = "Check the details. Use up to 1,000 characters."
    const val skip = "Skip"
    const val feedback = "Feedback"
    const val details = "Details"
    const val rejectReason = "Reason for rejecting"
    const val proposalFeedback = "Proposal feedback"
    const val proposalDetails = "Proposal details"
    const val showFull = "Show full symptom"
    const val showLess = "Show less"
    const val localDraft = "Draft on this phone"
    const val recorded = "Recorded on the visit"
    const val discardInfo =
        "Your draft hasn’t been sent. Discarding it leaves the recorded response unchanged."
    const val view = "View visit"
    const val confirmDiscard =
        "Remove this reading from this phone? The recorded response stays on the visit."
    const val wrongJob = "This visit doesn’t match the job. Return to the work order."
    const val checkChanged = "The check changed. Update the visit to check for a recorded response."
    const val update = "Update visit"
    const val unitChanged = "The equipment on this job has changed since diagnosis."
    const val safetyStop = "Safety stop. Do not perform this check. Consult your lead."
    const val safetyAttention = "Review the safety report in Sync."
    const val safetyAwaiting = "Safety report awaiting confirmation."
    const val safetyWaiting = "Safety report waiting to send."
    const val safetyRecorded = "Safety report recorded on this visit."
    const val safetyHeld = "This phone kept the stop. Delivery is unconfirmed."
    const val missingStep =
        "A newer check is missing. Update this visit before following instructions."
    const val causeConfirmed = "Cause confirmed"
    const val recordWork = "Record the work you completed and how you checked the result."
    const val waitingSync = "Waiting to sync this visit."
    const val paused =
        "Guidance paused. There’s no verified next check. Consult your lead or record your own findings."
    const val tryAgain = "Try guidance again"
    const val end = "End diagnosis"
    const val notes = "Visit notes"
    const val observation = "Observation"
    const val noteHint = "Team note"
    const val noteEntry = "$observation · $noteHint"
    const val saveNote = "Save note"
    const val saveForTeam = "Save for team"
    const val earlierAnswer = "Unsent answer · Earlier step"
    const val unsentAnswer = "The step changed. Your text has not been sent."
    const val saveAsNote = "Save as visit note"
    const val dismissAnswer = "Dismiss unsent answer"
    const val ended = "Diagnosis ended"
    const val pending = "Waiting to sync"
    const val awaitingTranscript = "Waiting for transcription."
    const val transcriptFailed = "Transcript unavailable."
    const val withheld = "Guidance withheld"
    const val expected = "Expected"
    const val proposal = "Proposed cause"
    const val accept = "Accept cause"
    const val confirmFinding =
        "Confirm your finding. Work performed and service checks must be entered separately."
    const val explain = "If you disagree, explain why"
    const val reject = "Reject and continue"
    const val reading = "Enter reading"
    const val voiceSaved =
        "Voice answer saved. You can type instead while transcription is pending."
    const val type = "Type answer"
    const val answer = "Your answer"
    const val quickAnswer = "Tap an answer to submit"
    const val submit = "Submit answer"
    const val skipOrReport = "Skip or report a concern"
    const val skipMode = "Skip this check"
    const val reportMode = "Report a concern"
    const val skipQuestion = "Why can’t you do this check?"
    const val reportQuestion = "What’s wrong with the guidance?"
    const val stopDetail =
        "Guidance stops for this visit. No lead is notified. You can add notes or ask a lead."
    const val reference = "Verified reference"
    const val causes = "Possible causes"
    const val reportProblem = "Report a problem or safety risk"
    const val reasonHint =
        "Choose a reason. An unsafe suggestion stops guided checks for this visit."
    const val optionalDetails = "Details (optional)"
    const val detailsHint = "Up to 1,000 characters"
    const val stopAndReport = "Stop and report safety concern"
    const val sendFeedback = "Send feedback"
    const val unsafe = "Stop and skip unsafe check"
    const val skipCheck = "Skip check"
    const val requestAnother = "Request another check"
    const val unknownDetails = "Unsent details · Unknown step"
    const val earlierDetails = "Unsent details · Earlier step"
    const val dismissDetails = "Dismiss unsent details"
    const val evidence = "Latest synced evidence · Read only"
    const val active = "Diagnosis active"
    const val concluded = "Diagnosis concluded"
    const val closed = "Visit closed"
    const val readOnly = "Read only"
    const val missingOriginal = "Original equipment details unavailable."
    const val note = "Visit note"
    const val closeNote = "Close note"
    const val noteInfo =
        "Closing keeps this draft on your phone. Saved notes go in your team’s visit log."
    const val noteTitle = "Note"
    const val more = "More actions"
    const val addNote = "Add note"
    const val noteLimit = "Use up to 4,000 characters."
    const val checkNote = "Review the visit and note before saving."
    const val jobChanged = "The job changed. Refresh this visit."
    const val offline = "Waiting for a connection to check the latest evidence."
    const val checkConnection = "Check connection"
    const val working =
        "Still working in the background. Refresh to check again, or add a note or photo below."
    const val refresh = "Refresh visit"
    const val stopWaiting = "Stop waiting"

    fun step(number: Int, title: String) = "Step $number · $title"

    fun earlierEntries(count: Int) = "Show earlier entries ($count remaining)"

    fun stepTitle(number: Int, kind: String) = "Step $number  /  $kind"

    fun steps(count: Int) = if (count == 1) "1 step" else "$count steps"

    fun answered(number: Int) = "Step $number · Already answered"

    fun viewGroup(group: String) = "View $group"

    fun readOnlyTitle(label: String) = "$label · Read only"

    fun originalUnit(equipment: String) = "At diagnosis · $equipment"

    fun currentUnit(equipment: String) = "Current unit · $equipment"

    fun reason(code: String) =
        when (code) {
            "unsafe" -> "Not safe to do"
            "no_access" -> "Can’t reach it"
            "no_tool" -> "Don’t have the tool"
            "not_applicable" -> "Doesn’t apply to this unit"
            "wrong_unit_type" -> "Wrong for this type of unit"
            "already_checked" -> "Already checked this"
            "unsafe_suggestion" -> "Unsafe suggestion"
            "inaccurate_citation" -> "Source does not say that"
            "other" -> "Something else"
            else -> ""
        }

    fun entryTitle(kind: String) =
        when (kind) {
            "symptom" -> ReportStrings.symptom
            "note" -> noteTitle
            "reading" -> CommonStrings.reading
            "answer" -> CommonStrings.answer
            "skip" -> skip
            "correction" -> "Correction"
            "feedback" -> feedback
            "photo" -> "Photo"
            "step_card" -> "Step"
            "superseded_card" -> "Replaced step"
            "conclusion_rejected" -> "Requested another check"
            "conclusion_accepted" -> causeConfirmed
            "abandoned" -> ended
            "resumed" -> "Diagnosis resumed"
            "error" -> "Guidance unavailable"
            else -> "Visit entry"
        }

    fun stepKind(kind: String) =
        when (kind) {
            "test" -> "Test"
            "ask" -> "Ask"
            "inspect" -> "Inspect"
            "conclude" -> "Conclude"
            else -> "Check"
        }
}
