import Foundation

struct DayResume {
    let action: DayShortcut
    let title, preview: String
    let warnings: [String]
    let stopped: Bool
    let visit: Record
}

extension Workspace {
    // The dock and the card share the same visit, including queued answers,
    // local safety stops and any newer step count from the work order.
    func dayResume(_ order: Record, _ snapshot: Record, _ stage: String) -> DayResume? {
        let user = profile.obj("user").id
        guard signedIn, !updateRequired, !snapshot.isEmpty,
            let job = chooseDayJob([order], user, queue)
        else { return nil }
        let visit = displayVisit(keepingSteps(snapshot, job.obj("session")))
        guard let action = dayShortcut(job, visit, user, drafts, queue) else { return nil }
        let title = [job.str("external_ref"), visitUnit(job.obj("asset")).title].joinedNonEmpty()
        let stopped = visit.rows("events").contains(where: safetyStop)
        let warnings = stopped || missingStep(visit) ? [] : currentCard(visit)?.strings("safety") ?? []
        return DayResume(
            action: action, title: title, preview: visitPreview(visit, stage), warnings: warnings, stopped: stopped,
            visit: visit)
    }
}
