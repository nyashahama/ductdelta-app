package com.ductdelta.mobile

// Use only the assignment on this row. Day can supply nested links,
// while cached jobs have the same links at the top level.
fun assignedToLabel(job: Record, userID: String): String {
    val owner = job.str("assigned_to")
    if (!validReportSession(owner) || !validReportSession(userID)) return ""
    if (owner == userID) return DayStrings.assignedToYou

    val another = DayStrings.otherTechnician
    if (!validReportSession(job.id) || job.int("version") <= 0) return another
    var person = job.obj("assignee")
    if (job.has("details")) {
        val links = job.obj("details")
        val nested = links.obj("assignee")
        // JobLinks cannot carry a second job, even if flattening made its fields agree.
        if (links.has("id") || links.has("version") || links.has("assigned_to")) return another
        // A flattened Day row can contain both copies. Never combine them.
        if (
            job.has("assignee") &&
                (person.id != nested.id ||
                    person.str("name") != nested.str("name") ||
                    person.opt("active") != nested.opt("active"))
        )
            return another
        person = nested
    }
    val name = singleLine(person.str("name"))
    val active = person.opt("active") as? Boolean ?: return another
    if (person.id != owner || name.isBlank()) return another
    return if (active) DayStrings.assigned(name) else DayStrings.inactive(name)
}
