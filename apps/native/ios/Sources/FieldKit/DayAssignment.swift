import Foundation

/// Use only the assignment on this row. Day can supply nested links,
/// while cached jobs have the same links at the top level.
func assignedToLabel(_ job: Record, _ userID: String) -> String {
    let owner = job.str("assigned_to")
    guard validReportSession(owner), validReportSession(userID) else { return "" }
    if owner == userID { return DayStrings.assignedToYou }

    let another = DayStrings.otherTechnician
    guard validReportSession(job.id), job.int("version") > 0 else { return another }
    var person = job.obj("assignee")
    if job["details"] != nil {
        let links = job.obj("details")
        let nested = links.obj("assignee")
        // JobLinks cannot carry a second job, even if flattening made its fields agree.
        guard links["id"] == nil, links["version"] == nil, links["assigned_to"] == nil else { return another }
        // A flattened Day row can contain both copies. Never combine them.
        if job["assignee"] != nil
            && (person.id != nested.id || person.str("name") != nested.str("name")
                || person.bool("active") != nested.bool("active"))
        {
            return another
        }
        person = nested
    }
    let name = singleLine(person.str("name"))
    guard person.id == owner, !name.isEmpty, let active = person.bool("active") else { return another }
    return active ? DayStrings.assigned(name) : DayStrings.inactive(name)
}
