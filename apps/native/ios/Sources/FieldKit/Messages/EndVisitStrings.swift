enum EndVisitStrings {
    static let safety = "safety concern"
    static let feedback = "check feedback"
    static let unsentSafety = "Your safety concern won’t be sent."
    static let observation = "observation"
    static let reading = "reading"
    static let checkJob = "Check the work order before ending this visit."
    static let fixed = "Fixed without guidance"
    static let wrongUnit = "Wrong unit"
    static let escalated = "Contacted a lead"
    static let other = "Other"
    static let chooseReason = "Choose a reason."
    static let repairReport = "repair report"
    static let discard = "End and discard drafts"
    static let changed = "The visit or draft changed. Review it before ending the diagnosis."
    static let escalationHint = "This records the contact. It won’t send a lead request."
    static let note = "End note"

    static func detail(_ reason: String, _ losses: [String], safety: Bool) -> String {
        let intro = "\(reason). The job stays open."
        guard let last = losses.last else { return intro + " Guided checks for this visit will end." }
        let list = losses.count > 1 ? losses.dropLast().joined(separator: ", ") + " and " + last : last
        let warning = safety ? unsentSafety + " " : ""
        let drafts = losses.count == 1 ? "\(list) draft" : "\(list) drafts"
        return warning + intro
            + " Once the server confirms, this phone will delete the unsent \(drafts) for this visit."
    }
}
