enum StartAction {
    case hidden, begin, add
}

// The form can be replaced by a comparison after a conflicting start.
// Keep the footer in step with the assignment, unit and loaded visit.
func startAction(
    _ route: Route, _ job: Record, _ visit: Record, _ user: String, _ changes: [Record],
    _ fields: [String: String]
) -> StartAction {
    guard route.page == .start, !route.id.isEmpty, job.id == route.id, !route.context.isEmpty,
        job.str("asset_id") == route.context, job.obj("asset").id == route.context,
        assignedWork(job, user), !job.flag("pending"), !reviewingAudio(fields)
    else { return .hidden }
    let status = job.obj("session").str("status")
    if status == "active" || status == "concluded" {
        guard status == "active", visit.str("status") == "active", visitWritable(job, visit, user, changes)
        else { return .hidden }
        return .add
    }
    return job.int("version") == route.version ? .begin : .hidden
}
