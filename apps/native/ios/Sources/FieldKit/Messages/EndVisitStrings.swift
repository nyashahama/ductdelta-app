enum EndVisitStrings {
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

    static func detail(_ reason: String, _ losses: [String]) -> String {
        let intro = "\(reason). The job stays open."
        guard let last = losses.last else { return intro + " Guided checks for this visit will end." }
        let list = losses.count > 1 ? losses.dropLast().joined(separator: ", ") + " and " + last : last
        return intro + " Once the server confirms, this phone will delete the unsent \(list) drafts for this visit."
    }
}
