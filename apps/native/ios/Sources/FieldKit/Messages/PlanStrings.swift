enum PlanStrings {
    static let chooseDate = "Choose today or a later date in company time."
    static let pastDue = "The office marked this update overdue. Choose a later date."
    static let saved = "Saved follow-up"
    static let overdue = "Customer update overdue"
    static let unverifiedDate = "Couldn’t verify the update date. Refresh before sharing."
    static let chooseOwner = "Choose a new owner."
    static let customerUpdate = "Customer update"
    static let reviewSharing = "Review before sharing. Copying sends nothing."
    static let copy = "Copy customer update"
    static let offline = "The office plan and owners are unavailable. Save a draft and reconnect to review it."
    static let checkAssignment = "Check the assignment, job status and unsent changes before editing."
    static let jobChanged = "The job or unit changed. Review the current work order before starting another plan."
    static let noResult = "No result chosen"
    static let noOwner = "No owner chosen"
    static let ownerUnavailable = "Owner unavailable"
    static let noDate = "No update date chosen"
    static let service = "Work done and current service"
    static let noSummary = "No summary yet"
    static let nextStep = "Next step"
    static let noNextStep = "No next step yet"
    static let resume = "Continue draft"
    static let edit = "Edit follow-up"
    static let reason = "Why is this open?"
    static let summary = "Customer summary"
    static let summaryHint = "What did you do? Is service restored?"
    static let nextStepHint = "What needs to happen?"
    static let ownerHint = "Who owns the next step?"
    static let chooseActiveOwner = "Choose an active owner before saving."
    static let date = "Update customer by"
    static let calendar = "Choose update date"
    static let dateHint = "YYYYMMDD"
    static let today = "Today"
    static let tomorrow = "Tomorrow"
    static let saveDraft = "Save draft"
    static let save = "Save follow-up"
    static let checkJob = "Check Sync and the work order before saving this follow-up."
    static let selectOwner = "Select a reason and active owner."
    static let invalidDate = "Choose today or later, or enter eight digits, year first."
    static let requiredSummary = "a customer summary"
    static let requiredNextStep = "the next step"
    static let tooLong = "Use up to 1,000 characters for the summary and 500 for the next step."
    static let part = "Waiting for a part"
    static let approval = "Waiting for approval"
    static let temporary = "Temporary work"
    static let needsLead = "Lead review needed"
    static let wrongJob = "The follow-up belongs to another job."
    static let changed = "The follow-up changed. Review it before copying."
    static let selectUpdate = "Select the update above to copy it."
    static let review = "Review your follow-up before saving."
    static let unconfirmed = "Couldn’t confirm this follow-up. Check the work order before trying again."

    static func updateBy(_ date: String) -> String {
        "Update by \(date)"
    }

    static func dateHelp(_ timeZone: String) -> String {
        "Dates follow \(timeZone). This job stays open."
    }

    static func customerMessage(_ result: String, _ summary: String, _ nextAction: String, _ date: String) -> String
    {
        "\(result). \(summary)\nNext step: \(nextAction)\nWe’ll update you by \(date)."
    }

    static func next(_ action: String) -> String {
        "Next step: \(action)"
    }

    static func owner(_ name: String) -> String {
        "Owner · \(name)"
    }
}
