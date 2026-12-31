package com.ductdelta.mobile

object DraftStrings {
    const val empty = "No unfinished drafts on this phone."
    const val earlier = "Earlier draft"
    const val copy = "Copy draft"
    const val resume = "Resume draft"
    const val copyQuestion =
        "Check your current assignment and copy these entries to a new draft? The earlier copy stays here. Nothing is sent."
    const val discardEarlier = "Discard earlier draft"
    const val discard = "Discard draft"
    const val discardQuestion = "Remove this draft from this phone?"
    const val repair = "Repair draft"
    const val saved = "Saved draft"
    const val unsentEdits = "Unsent edits"
    const val unitChanged = "Unit changed"
    const val checkVisit = "Check visit"
    const val originalVisit = "Review the original visit"
    const val cannotOpen = "This draft could not be opened."
    const val checkStep = "Check the original step and measurement unit."
    const val checkJob = "Check job"
    const val changed = "The draft changed. Check the saved copy before discarding it."
    const val leaveIssue = "Leave this issue?"
    const val saveLater = "Save for later"
    const val discardChanges = "Discard changes"
    const val keepEditing = "Keep editing"
    const val leaveInfo = "Save the issue and attachments on this phone or discard your changes."
    const val notSaved = "Draft not saved"
    const val leaveWithoutSaving = "Leave without saving"
    const val loseEdits = "Leaving loses your latest edits. Any earlier draft stays on this phone."
    const val discardEditsQuestion = "Discard report edits?"
    const val discardEdits = "Discard edits"
    const val unsent = "Your changes have not been sent."
    const val repairNotes = "Repair notes"
    const val reviewVisit = "Check the original visit before using this repair draft."
    const val checkReport = "Check report"
    const val noSite = "No site selected"
    const val readingChanged = "The reading changed. Check the saved and recorded values again."
    const val skipped = "Skipped"
    const val checkUnit = "Check the unit on the job. This draft stays separate."
    const val separateUnit =
        "The unit changed. Keep this draft separate from the current equipment."
    const val reopened =
        "This job may have been reopened after a repair. This draft stays with the earlier visit."
    const val earlierVisit =
        "This report belongs to an earlier visit. Only your own notes can be used for reference."
    const val anotherDraft =
        "A separate draft is already saved for this visit. Both drafts are on this phone."
    const val workChanged = "The work order changed. Review this earlier draft separately."
    const val checkSync = "Check Sync before moving this report. Your draft is still on this phone."
    const val beforeDiagnosis =
        "You started this report before diagnosis. Review your work before moving it to this visit."
    const val checkDiagnosis =
        "Review the current diagnosis before using this report. Your draft is still on this phone."
    const val reviewBoth = "The visit or draft changed. Check both drafts again."
    const val freeSpace = "Free up storage."
    const val noSpace = "Couldn't save this draft. Free some space and try again."
    const val removeEdits = "Remove your unsent edits from this phone?"
    const val unsentDraft = "Unsent draft"
    const val unavailable = "You can’t send this draft now."

    fun position(number: Int, total: Int) = "Draft $number of $total"

    fun unsentReference(reference: String) = "Unsent · $reference"

    fun step(number: Int) = "Step $number"
}
