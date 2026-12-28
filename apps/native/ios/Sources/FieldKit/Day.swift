import Foundation

func listJobs(_ rows: [Record], _ changes: [Record], _ page: Page, _ term: String, _ submitted: Bool) -> [Record] {
    let stored = Set(rows.map(\.id))
    let queued = changes.filter {
        $0.str("path") == "/v1/jobs" && $0["error"] == nil && !stored.contains($0.obj("body").id)
    }
    .map { $0.obj("body") }
    var seen = Set<String>()
    return (queued + rows).compactMap { raw in
        guard seen.insert(raw.id).inserted else { return nil }
        let job = jobView(raw.adding(raw.obj("details")), changes)
        if page == .history && !["closed", "cancelled"].contains(job.str("status")) { return nil }
        if page == .find && (!submitted || !stored.contains(raw.id)) && !matchesFieldRecord(job, term) {
            return nil
        }
        return job
    }
}

struct DayShortcut {
    let title: String
    let route: Route
}

/// A direct action belongs to the same active visit. Opening it still reloads
/// the job and verifies the current card before the technician can answer.
func dayShortcut(_ job: Record, _ visit: Record, _ user: String, _ drafts: Record, _ changes: [Record])
    -> DayShortcut?
{
    guard visitWritable(job, visit, user, []) else { return nil }
    if !visitWritable(job, visit, user, changes)
        || changes.contains(where: { $0.str("resource_id") == visit.id && $0["error"] != nil })
    {
        return DayShortcut(title: DayStrings.reviewSync, route: Route(.sync))
    }
    let next = Route(.visit, visit.id, job.id)
    if visit.rows("events").contains(where: safetyStop) {
        return DayShortcut(title: DayStrings.reviewStop, route: next)
    }
    let repair = Route(.repair, job.id, job.str("asset_id"), job.int("version"))
    if drafts[repair.draft] != nil { return DayShortcut(title: DayStrings.continueRepair, route: repair) }
    if missingStep(visit) { return DayShortcut(title: VisitStrings.update, route: next) }
    if let card = currentCard(visit) {
        let reading = Route(.reading, visit.id, job.id, card.int("seq"))
        if card.str("kind") == "test" && !drafts.obj(reading.draft).str("reading").isEmpty {
            return DayShortcut(title: DayStrings.resumeReading, route: reading)
        }
        if card.str("kind") == "conclude" { return DayShortcut(title: DayStrings.reviewConclusion, route: next) }
    }
    return DayShortcut(title: DayStrings.continueVisit, route: next)
}

extension FieldModel {
    func dayDetails(_ action: DayShortcut, _ visit: Record) -> String {
        guard action.route.page == .reading, let card = currentCard(visit) else { return "" }
        let draft = workspace.drafts.obj(action.route.draft)
        let expected = card.obj("expected")
        let unit = draft.str("unit").fallback(preferredUnit(expected.str("unit"), company.str("unit_system")))
        let raw = draft.str("reading")
        guard let spec = specs[unit] else { return "" }
        let scale = meterScale(expected, unit, spec.parse(raw))
        return [DayStrings.draft, raw + " " + spec.label, scale?.comparison(spec.label) ?? ""].joinedNonEmpty()
    }
}
