enum DraftStrings {
    static let empty = "No unfinished drafts on this phone."
    static let earlier = "Earlier draft"
    static let copy = "Copy draft"
    static let resume = "Resume draft"
    static let copyQuestion =
        "Check your current assignment and copy these entries to a new draft? The earlier copy stays here. Nothing is sent."
    static let discardEarlier = "Discard earlier draft"
    static let discard = "Discard draft"
    static let discardQuestion = "Remove this draft from this phone?"
    static let repair = "Repair draft"
    static let saved = "Saved draft"
    static let unsentEdits = "Unsent edits"
    static let unitChanged = "Unit changed"
    static let checkVisit = "Check visit"
    static let originalVisit = "Review the original visit"
    static let cannotOpen = "This draft could not be opened."
    static let checkStep = "Check the original step and measurement unit."
    static let checkJob = "Check job"
    static let changed = "The draft changed. Check the saved copy before discarding it."
    static let leaveIssue = "Leave this issue?"
    static let saveLater = "Save for later"
    static let discardChanges = "Discard changes"
    static let keepEditing = "Keep editing"
    static let leaveInfo = "Save the issue and attachments on this phone or discard your changes."
    static let notSaved = "Draft not saved"
    static let leaveWithoutSaving = "Leave without saving"
    static let loseEdits = "Leaving loses your latest edits. Any earlier draft stays on this phone."
    static let discardEditsQuestion = "Discard report edits?"
    static let discardEdits = "Discard edits"
    static let unsent = "Your changes have not been sent."
    static let repairNotes = "Repair notes"
    static let reviewVisit = "Check the original visit before using this repair draft."
    static let checkReport = "Check report"
    static let noSite = "No site selected"
    static let readingChanged = "The reading changed. Check the saved and recorded values again."
    static let skipped = "Skipped"
    static let checkUnit = "Check the unit on the job. This draft stays separate."
    static let separateUnit = "The unit changed. Keep this draft separate from the current equipment."
    static let reopened =
        "This job may have been reopened after a repair. This draft stays with the earlier visit."
    static let earlierVisit =
        "This report belongs to an earlier visit. Only your own notes can be used for reference."
    static let anotherDraft = "A separate draft is already saved for this visit. Both drafts are on this phone."
    static let workChanged = "The work order changed. Review this earlier draft separately."
    static let checkSync = "Check Sync before moving this report. Your draft is still on this phone."
    static let beforeDiagnosis =
        "You started this report before diagnosis. Review your work before moving it to this visit."
    static let checkDiagnosis =
        "Review the current diagnosis before using this report. Your draft is still on this phone."
    static let reviewBoth = "The visit or draft changed. Check both drafts again."
    static let noSpace = "Couldn't save this draft. Free some space and try again."
    static let freeSpace = "Free up storage."
    static let removeEdits = "Remove your unsent edits from this phone?"
    static let unsentDraft = "Unsent draft"
    static let unavailable = "You can’t send this draft now."

    static func position(_ number: Int, _ total: Int) -> String {
        "Draft \(number) of \(total)"
    }

    static func unsentReference(_ reference: String) -> String {
        "Unsent · \(reference)"
    }

    static func step(_ number: Int) -> String {
        "Step \(number)"
    }
}
