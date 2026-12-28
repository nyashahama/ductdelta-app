enum JobStrings {
    static let changed = "The job, assignment or unit changed. Review the work order."
    static let reviewVisit = "Review the current visit on the work order."
    static let checkDiagnosis = "Check the current diagnosis before continuing."
    static let detailsChanged = "Site or equipment details conflict. Refresh before choosing a job."
    static let accessChanged = "Work order details do not match. Refresh to check access."
    static let checkVisit = "Check the visit and try again."
    static let eventsChanged = "Visit events changed. Refresh before continuing."
    static let returnToJob = "Return to the current work order."
    static let wrongVisit = "This record does not match the visit."
    static let originalUnitChanged = "The job or original equipment changed. Return to the work order."
    static let visitChanged = "The visit changed. Return to the work order to review it."
    static let assignmentChanged = "This assignment or unit changed. Return to the work order to review it."
    static let syncRequired = "Sync the outstanding changes before continuing this job."
    static let searchFailed = "Couldn’t check these jobs. Try again."
    static let wrongModel = "These results don't match the selected model. Try again."
    static let noModels = "No matching models."
    static let cancelReview = "Cancellation needs review"
    static let cancelling = "Cancelling"
    static let saving = "Saving changes"
    static let unknownTime = "Opening time unavailable"
    static let refusedChanged = "Job changed. Review the refused cancellation"
    static let refused = "Review the refused cancellation"
    static let changedBeforeCancel = "This job changed. Review it before cancelling."
    static let siteChanged = "The site changed. Review this job before cancelling."
    static let cannotCancel = "Couldn’t save the cancellation. Check your phone’s storage and try again."
    static let manage = "Manage job"
    static let keepWorking = "Keep working"
    static let cancel = "Cancel job"
    static let ending = "Ending diagnosis"
    static let closing = "Closing"
    static let selecting = "Selecting unit"
    static let creating = "Creating job"
    static let needsUnit = "Unit to identify"
    static let safetyConcern =
        "A safety concern was reported during an earlier diagnosis. Check the original equipment and consult your lead."
    static let reviewConcern = "Review safety concern"
    static let manuals = "Unit manuals"
    static let noManual = "No matching manuals for this unit."
    static let issue = "Reported issue"
    static let noIssue = "No issue recorded"
    static let history = "Unit details and history"
    static let reviewUnsent = "Review unsent report"
    static let identifyOffline = "Saved on this phone. Identify the equipment now or after sync."
    static let repairOffline = "Saved on this phone. The repair will sync after the job and unit."
    static let recordRepair = "Record repair"
    static let resumeRepair = "Resume repair draft"
    static let duplicate = "This serial number is already on file. Compare the sites before linking the unit."
    static let reviewMatch = "Review matching unit"
    static let reviewSync = "Review changes that couldn’t sync."
    static let syncFirst = "Saved on this phone. Sync before continuing."
    static let refreshUnit = "Unit details unavailable. Refresh before continuing."
    static let reviewDiagnosis = "Review diagnosis"
    static let continueDiagnosis = "Continue diagnosis"
    static let viewDraft = "View repair draft"
    static let earlierRepair = "Earlier repair draft"
    static let reviewSaved = "Review saved work"
    static let checkUnit = "Check unit"
    static let followUpDraft = "Continue follow-up draft"
    static let leaveFollowUp = "Leave a follow-up"
    static let reviewFollowUp = "Review follow-up"
    static let log = "Diagnosis log"
    static let nameplate = "View nameplate"
    static let serviceHistory = "Service history"
    static let noVisits = "No previous visits."
    static let viewReport = "View report"
    static let mapsUnavailable = "Couldn’t open Maps. Copy the address and paste it into your map app."
    static let directions = "Open in Maps"
    static let addressCopied = "Address copied"
    static let selectAddress = "Couldn’t copy. Hold the address to select it."
    static let copyAddress = "Copy address"
    static let closed = "Closed"
    static let opened = "Opened"

    static func waiting(_ operation: String) -> String {
        "\(operation) · Waiting to send"
    }

    static func workOrder(_ reference: String) -> String {
        "Work order \(reference)"
    }

    static func visit(_ position: String) -> String {
        "Visit \(position)"
    }

    static func openedAt(_ time: String) -> String {
        "Opened \(time)"
    }

    static func removeQuestion(_ context: String) -> String {
        "\(context)\n\nRemove this job from active work?"
    }
}
