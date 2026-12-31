package com.ductdelta.mobile

object PlanStrings {
    const val chooseDate = "Choose today or a later date in company time."
    const val pastDue = "The office marked this update overdue. Choose a later date."
    const val saved = "Saved follow-up"
    const val overdue = "Customer update overdue"
    const val unverifiedDate = "Couldn’t verify the update date. Refresh before sharing."
    const val chooseOwner = "Choose a new owner."
    const val customerUpdate = "Customer update"
    const val reviewSharing = "Review before sharing. Copying sends nothing."
    const val copy = "Copy customer update"
    const val offline =
        "The office plan and owners are unavailable. Save a draft and reconnect to review it."
    const val checkAssignment =
        "Check the assignment, job status and unsent changes before editing."
    const val jobChanged =
        "The job or unit changed. Review the current work order before starting another plan."
    const val noResult = "No result chosen"
    const val noOwner = "No owner chosen"
    const val ownerUnavailable = "Owner unavailable"
    const val noDate = "No update date chosen"
    const val service = "Work done and current service"
    const val noSummary = "No summary yet"
    const val nextStep = "Next step"
    const val noNextStep = "No next step yet"
    const val resume = "Continue draft"
    const val edit = "Edit follow-up"
    const val reason = "Why is this open?"
    const val summary = "Customer summary"
    const val summaryHint = "What did you do? Is service restored?"
    const val nextStepHint = "What needs to happen?"
    const val ownerHint = "Who owns the next step?"
    const val chooseActiveOwner = "Choose an active owner before saving."
    const val date = "Update customer by"
    const val calendar = "Choose update date"
    const val dateHint = "YYYYMMDD"
    const val today = "Today"
    const val tomorrow = "Tomorrow"
    const val saveDraft = "Save draft"
    const val save = "Save follow-up"
    const val checkJob = "Check Sync and the work order before saving this follow-up."
    const val selectOwner = "Select a reason and active owner."
    const val invalidDate = "Choose today or later, or enter eight digits, year first."
    const val requiredSummary = "a customer summary"
    const val requiredNextStep = "the next step"
    const val tooLong = "Use up to 1,000 characters for the summary and 500 for the next step."
    const val part = "Waiting for a part"
    const val approval = "Waiting for approval"
    const val temporary = "Temporary work"
    const val needsLead = "Lead review needed"
    const val wrongJob = "The follow-up belongs to another job."
    const val changed = "The follow-up changed. Review it before copying."
    const val selectUpdate = "Select the update above to copy it."
    const val review = "Review your follow-up before saving."
    const val unconfirmed = "Couldn’t confirm this follow-up. Check the work order before trying again."

    fun updateBy(date: String) = "Update by $date"

    fun dateHelp(timeZone: String) =
        "Dates follow $timeZone. This job stays open."

    fun customerMessage(result: String, summary: String, nextAction: String, date: String) =
        "$result. $summary\nNext step: $nextAction\nWe’ll update you by $date."

    fun next(action: String) = "Next step: $action"

    fun owner(name: String) = "Owner · $name"
}
