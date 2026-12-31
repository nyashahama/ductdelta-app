enum ReportStrings {
    static let shortTitle = "Report"
    static let example = "R-410A"
    static let job = "Job report"
    static let diagnosis = "Diagnosis report"
    static let waiting = "Saved on this phone. Waiting for server confirmation."
    static let copyOffice = "Copy office notes"
    static let changed = "The report changed. Review Sync before copying."
    static let copied = "Office notes copied"
    static let selectOffice = "Select the notes above to copy them."
    static let openUnsent = "Open unsent report"
    static let correctCheck = "Correct service check"
    static let original = "Original report"
    static let copy = "Copy report"
    static let saveOffline = "Save report offline"
    static let saveAndClose = "Save and close job"
    static let repairWork = "Fault and repair"
    static let details = "Parts and notes"
    static let service = "Service at visit"
    static let chooseAgain =
        "Choose the result again. Enter a new test or reason, even if the report includes a reading."
    static let verify = "How did you verify service?"
    static let test = "Test performed and result"
    static let reason = "Why couldn’t you verify service?"
    static let checkTooLong = "Shorten the check to 500 characters or fewer."
    static let describeTest = "Describe the successful test or choose Unable to verify."
    static let explainMissing = "Explain why service could not be checked."
    static let replaceCheck =
        "Replace the service check and close the job when this report syncs? Your work, readings, parts and team notes stay the same."
    static let cannotCorrect = "This report is no longer available to correct. Review the saved changes in Sync."
    static let confirmedReport = "Confirmed report"
    static let unsent = "Your unsent report"
    static let checkWorkOrder =
        "This repair wasn’t sent. Check the work order in Day before starting another report."
    static let unmatched = "We couldn’t confirm this report matches a saved assignment. Check the latest visit."
    static let copyEndNote = "Copy end note"
    static let copyUnsent = "Copy unsent report"
    static let copyDetails = "Copy details"
    static let reviewReport = "Review latest report"
    static let viewJob = "View job"
    static let reviewJob = "Review latest job"
    static let discard = "Discard unsent report"
    static let confirmDiscard = "Remove only this unsent report? The confirmed repair and any newer work stay."
    static let unmatchedBeforeSharing =
        "We couldn’t match this report to a saved assignment. Check the latest visit before sharing."
    static let assignmentChanged =
        "The assignment, equipment or visit changed. Return to the work order to review it."
    static let visitConflict = "A visit change needs attention. Review it in Sync before closing this job."
    static let evidenceChanged = "The visit changed. Review the evidence and choose the service result again."
    static let unsaved = "Unsaved report edits"
    static let saved = "Saved report"
    static let before = "Before repair"
    static let after = "After repair"
    static let verification = "Verification"
    static let previousCheck = "Previous check"
    static let draftCheck = "Draft verification"
    static let draftReason = "Draft reason"
    static let pendingFaults = "Pending fault codes"
    static let concurrentEdit = "Another edit was saved. Copy your edits before opening the latest report."
    static let noLongerEditable =
        "This report can no longer be edited. Copy your edits before opening the latest report."
    static let editNotConfirmed = "Couldn’t confirm the change. Your edits are saved on this phone."
    static let signIn = "Sign in again to edit this report."
    static let access = "You no longer have access to this report."
    static let latest = "Open the latest report to check the visit, equipment and version."
    static let reconnect = "Reconnect and refresh this report before editing."
    static let notYours = "You can only edit reports you confirmed. Ask a lead to make any changes."
    static let leadReviewed = "A lead reviewed this report. Ask a lead to make any changes."
    static let deadline = "Refresh the report to check its editing deadline."
    static let expired = "The 24-hour editing window has closed. Ask a lead to make any changes."
    static let reviewDiagnosis = "Review the current diagnosis before recording a repair."
    static let reviewUnsent = "Review the unsent report in Sync."
    static let unavailable = "This report is no longer available."
    static let visitChanged = "The visit changed. Review the latest report before editing."
    static let syncFirst = "Sync the outstanding changes before editing this report."
    static let logMissing = "This visit log is unavailable. Refresh the report to check again."
    static let unverified = "Unable to verify"
    static let originalUnavailable =
        "Couldn’t verify the original report. Review the saved report before retrying."
    static let draftChanged = "The draft or its visit changed. Review the earlier copy in Saved drafts."
    static let duplicateDraft = "An editable draft already exists. Both copies are still in Saved drafts."
    static let restored = "Repaired and checked"
    static let quantityHint = "Enter a valid quantity with up to two decimal places."
    static let requiredCause = "the confirmed cause"
    static let requiredWork = "the completed work"
    static let symptomRequired = "Enter the symptom."
    static let checkVisit = "Check the visit again before saving."
    static let wait = "Wait before saving again."
    static let reviewBeforeSave = "Review the updated work order before saving."
    static let updated = "Report updated"
    static let reopened = "The job was reopened after another repair. Your report wasn’t sent."
    static let closed = "Another repair closed this job. Your report wasn’t sent."
    static let diagnosisSymptom = "Diagnosis symptom"
    static let useDiagnosis = "Use diagnosis symptom"
    static let observed = "What did you observe?"
    static let checkCodes = "Check fault codes"
    static let none = "None added"
    static let oneCode = "1 code"
    static let suggestions = "Suggestions available"
    static let missingNumber = "Part number needed"
    static let onePart = "1 part"
    static let missingType = "Type needed"
    static let oneEntry = "1 entry"
    static let enterCause = "Enter the confirmed cause."
    static let enterWork = "Enter the completed work."
    static let confirmUnusual = "Confirm the unusual follow-up reading."
    static let checkUnit = "Remove the reading or check the original unit."
    static let chooseResult = "Choose the service result."
    static let checkLimit = "Use at most 500 characters."
    static let enterCheck = "Enter a successful check or a follow-up reading."
    static let newEvidence = "Record new evidence for the changed service result."
    static let notesLimit = "Shorten the notes. The check, reading and notes can use 4,000 characters in total."
    static let confirmAndClose = "Confirm and close"
    static let saveLater = "Save offline"
    static let close = "Close job"
    static let offlineInfo =
        "This report will send when you reconnect. The job stays open until the server confirms the repair."
    static let closingDiscards = "Closing this job will discard that draft."
    static let reviewInfo =
        "This sends the report and closes the job."
    static let draftSaved = "Draft saved on this phone. Nothing sent."
    static let offlineDraft = "Offline. Drafts stay on this phone until you save the report."
    static let code = "Code on display"
    static let nextCode = "Next code"
    static let tooManyCodes = "Remove a code before adding another. You can save up to 20 fault codes."
    static let codeLimit = "Use up to 40 characters per uppercase code."
    static let invalidCode = "Re-enter the fault code."
    static let wrongVisit = "The visit does not match this report."
    static let originalChanged = "The original visit changed. Copy your edits before opening the latest report."
    static let missingUnit = "Original unit details unavailable."
    static let useDraft = "Use earlier draft"
    static let moveQuestion =
        "Move this work to the current diagnosis? Choose the service result again before saving. Nothing will be sent."
    static let openDraft = "Open current draft"
    static let manageDrafts = "Manage saved drafts"
    static let checkingHistory = "Checking visit history…"
    static let checkVisitAgain = "Check visit again"
    static let recordChanged = "The record changed. Review the new version before saving."
    static let symptom = "Symptom"
    static let safetyConcern =
        "Safety stop. Do not perform the disputed check. Record only your own findings."
    static let staleEvidence = "The evidence changed. Review your own work and choose the service result again."
    static let missingEvidence = "Visit evidence is unavailable. Only your own findings can be used."
    static let useCause = "Use accepted cause"
    static let replaceCause = "Replace the current cause with the one you accepted in this visit?"
    static let cause = "Confirmed cause"
    static let causeHint = "What did you find?"
    static let work = "Work performed"
    static let workEntry = work + " · " + PlanStrings.customerUpdate
    static let workHint = "What did you do?"
    static let workWarning =
        "Customers may see this. Keep internal details in private notes."
    static let missingCheck =
        "The follow-up reading has no matching check. Remove it or review the original unit."
    static let previous = "Previous check for reference"
    static let verifyAgain = "Confirm the service result again before saving."
    static let followUpEnds =
        "Closing this job ends any active follow-up. Keep it open if another visit is needed."
    static let privateNotes = "Private service notes"
    static let privateHint = "For your team only."
    static let keepJobOpen = "Keep job open"
    static let saveEdits = "Save edits"
    static let checkBeforeSending = "Check your changes before sending."
    static let save = "Save"
    static let followUp = "Plan a follow-up"
    static let changedTitle = "Report changed"
    static let reviewEdits = "Review your edits"
    static let copyEdits = "Copy edits"
    static let viewLatest = "View latest report"
    static let separatorHint = "Separate codes with commas"
    static let addCode = "Add code"
    static let number = "Part number"
    static let description = "Description"
    static let quantityTitle = "Quantity"
    static let removePart = "Remove part"
    static let suggestedParts = "Suggested parts"
    static let usedParts = "Add only parts you used and enter the quantity."
    static let addPart = "Add part"
    static let chargedLabel = "Charged (lb)"
    static let recoveredLabel = "Recovered (lb)"
    static let removeGas = "Remove refrigerant"
    static let addGas = "Add refrigerant"
    static let earlierVisit = "Earlier visit"
    static let delivered = "Report synced"
    static let confirmed = "Confirmed"
    static let outcome = "Callback review"
    static let note = "Note for technicians"
    static let reconnectLog = "Reconnect to check the visit log."
    static let missingLog = "The visit log is unavailable."
    static let checkLog = "Check visit log"
    static let openLog = "View visit log"
    static let earlierLog = "Earlier visit log"
    static let earlierReport = "Earlier report"
    static let reconnectHistory = "Reconnect to open other reports and visit logs."
    static let held = "Lead confirmed the repair held"
    static let confirmedCallback = "Confirmed callback"
    static let possibleCallback = "Possible callback"
    static let waitingOutcome = "Awaiting a decision"
    static let unknownOutcome = "No verified decision"
    static let missingQuantity = "Enter a quantity."
    static let missingAmount = "Enter an amount or 0."
    static let minQuantity = "Use at least 0.01."
    static let minAmount = "Use at least 0."
    static let maxQuantity = "Maximum 99,999,999.99."
    static let maxAmount = "Maximum 999,999.99 lb."
    static let decimalLimit = "Use up to 2 decimal places."
    static let checkPartCount = "Check the number of parts in this draft."
    static let partLimit = "Use up to 30 parts."
    static let removeEmptyPart = "Enter a part number or remove this part."
    static let invalidNumber = "Re-enter the part number."
    static let numberLimit = "Use at most 60 characters for the part number."
    static let invalidDescription = "Re-enter the description."
    static let descriptionLimit = "Use at most 200 characters for the description."
    static let checkGasCount = "Check the number of refrigerant entries in this draft."
    static let gasLimit = "Use up to 5 refrigerant entries."
    static let enterType = "Enter the type, for example R-410A."
    static let enterAmount = "Enter lb recovered or charged."
    static let partsTitle = "Parts"

    static func part(_ number: Int) -> String {
        "Part \(number)"
    }

    static func refrigerant(_ number: Int) -> String {
        "Refrigerant \(number)"
    }

    static func quantity(_ value: String) -> String {
        "Quantity \(value)"
    }

    static func charged(_ amount: String) -> String {
        "Charged \(amount) lb"
    }

    static func recovered(_ amount: String) -> String {
        "Recovered \(amount) lb"
    }

    static func checkFields(_ count: Int) -> String {
        count == 1 ? "Check 1 field" : "Check \(count) fields"
    }

    static func codes(_ count: Int) -> String {
        "\(count) codes"
    }

    static func parts(_ count: Int) -> String {
        "\(count) parts"
    }

    static func entries(_ count: Int) -> String {
        "\(count) entries"
    }

    static func limit(_ limit: Int) -> String {
        "Use at most \(limit) characters."
    }

    static func position(_ number: Int, _ total: Int) -> String {
        "Report \(number) of \(total)"
    }

    static func removeCode(_ index: Int) -> String {
        "Remove code \(index)"
    }

    static let quantityUnavailable = "Quantity unavailable"
    static let recoveredUnavailable = "Recovered amount unavailable"
    static let chargedUnavailable = "Charged amount unavailable"

    static func earlierLogs(_ count: Int) -> String {
        "Earlier visit logs (\(count))"
    }

    static func earlierReports(_ count: Int) -> String {
        "Earlier reports (\(count))"
    }

    static func saveIn(_ seconds: Int) -> String {
        "Save in \(seconds)s"
    }

    static func addItem(_ item: String) -> String {
        "Add \(item)"
    }

    static func verified(_ check: String) -> String {
        "Verification: \(check)"
    }

    static func reviewed(_ date: String) -> String {
        "Reviewed · \(date)"
    }
}
