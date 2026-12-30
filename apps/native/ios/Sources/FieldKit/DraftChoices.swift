import Foundation

struct DraftChoice: Equatable {
    let route: Route?
    let detail: String
    var title: String {
        guard let route else { return DraftStrings.saved }
        return route.page == .job ? DraftStrings.repair : route.page.title
    }
    var removalContext: String { [title, detail].joinedNonEmpty("\n") }
}

private func draftRoute(_ key: String, _ draft: Record) -> Route? {
    guard let target = Route(draft: key), target.draft == key, !key.isEmpty,
        !draft.isEmpty, draft is [String: String]
    else { return nil }
    if target.page == .new { return target == Route(.new) ? target : nil }
    guard linkID(target.id) != nil else { return nil }
    let unit = linkID(target.context) != nil
    switch target.page {
    case .reading:
        guard target.version > 0, unit, !draft.str("reading").trimmed.isEmpty,
            measurementUnits.contains(draft.str("unit"))
        else { return nil }
    case .visit:
        guard target.version == 0, unit else { return nil }
    case .help, .reply:
        guard target.version == 0, target.context.isEmpty else { return nil }
    case .identify:
        guard target.version > 0, target.context.isEmpty else { return nil }
    case .plan:
        guard target.version > 0, target.context.isEmpty || unit else { return nil }
    case .start, .repair, .edit:
        guard target.version > 0, unit else { return nil }
    default: return nil
    }
    return target
}

private struct DraftLabel {
    let key: String
    let route: Route
    let heading: String
    let serial: String
    let opened: String
    let note: String
    var jobFirst = false
    var job: String { [.reading, .visit].contains(route.page) ? route.context : route.id }
    var group: String { route.page.rawValue + "\n" + heading.lowercased() }
}

extension Workspace {
    // Work from the same authorized job projection as Day. Never pull the
    // serial from the old draft or use a fault or a reading as its title.
    private func draftLabel(_ route: Route, _ draft: Record, step: Int) -> DraftLabel? {
        let visit = [.visit, .reading].contains(route.page)
        var id = visit ? route.context : route.id
        var note = ""
        if route.page == .edit {
            guard let report = try? cached(route.path),
                readableReport(report, route.id), report.str("asset_id") == route.context,
                report.int("version") >= route.version,
                draft.str("_editContext") == reportEditContext(report),
                let context = reportContext(report.str("job_id")),
                let link = reportHistory(context.job, profile, report, context.blocked)?.source
            else { return nil }
            id = link.job
            note = [
                link.total > 1 ? link.label : "",
                report.int("version") > route.version ? ReportStrings.changedTitle : DraftStrings.unsentEdits,
            ].joinedNonEmpty()
        }
        guard ![Page.new, .help, .reply].contains(route.page),
            let saved = try? cached("/jobs/" + id)
        else { return nil }
        let job = withJobSite(jobView(saved.isEmpty ? ["id": id] : saved, queue))
        let asset = job.obj("asset")
        let assignee = job.obj("assignee")
        let user = profile.obj("user").id
        // Only the local queue can establish a new job without an assignee.
        let creating =
            saved.isEmpty && job.str("assigned_to").isEmpty && !job.str("pending_creation").isEmpty
            && !job.flag("refused")
        guard job.id == id, job.str("assigned_to") == user || creating,
            assignee.isEmpty || assignee.id == user && assignee.flag("active"),
            [saved, job, asset, assignee, job.obj("session")].allSatisfy({ sameCompany($0, profile) }),
            !saved.flag("refused"), !asset.flag("refused"), !assignee.flag("refused")
        else { return nil }
        let unit = job.str("asset_id")
        if visit, job.obj("session").id != route.id { return nil }
        let expectsUnit = [.start, .repair, .plan].contains(route.page)
        if expectsUnit, !unit.isEmpty, route.context != unit {
            return DraftLabel(
                key: route.draft, route: route, heading: DraftStrings.unitChanged, serial: "", opened: "", note: "")
        }
        if route.page == .edit && unit != route.context { return nil }
        guard asset.id == unit else { return nil }
        let ref = singleLine(job.str("external_ref"))
        let site = singleLine(asset.str("site_name"))
        if expectsUnit && unit.isEmpty && !route.context.isEmpty { note = JobStrings.checkUnit }
        if route.page == .reading { note = step > 0 ? DraftStrings.step(step) : DraftStrings.checkVisit }
        if route.page == .repair && guidedRepair(draft) {
            note = [note, DraftStrings.originalVisit].joinedNonEmpty()
        } else if route.page == .repair, !unit.isEmpty, earlierRepair(route) != nil {
            note = JobStrings.earlierRepair
        }
        let heading = [ref, site].joinedNonEmpty()
        let serial = unit.isEmpty ? "" : singleLine(asset.str("serial"))
        return DraftLabel(
            key: route.draft, route: route, heading: heading, serial: serial, opened: job.str("opened_at"),
            note: note,
            jobFirst: route.page == .repair && unit.isEmpty && !job.flag("pending")
                && earlierRepair(route) != nil)
    }

    func draftChoices(_ zone: TimeZone) -> [String: DraftChoice] {
        guard signedIn, !updateRequired, validSession(origin, profile) else { return [:] }
        var choices = [String: DraftChoice]()
        var labels = [DraftLabel]()
        var sessions = [String: Record]()
        for key in drafts.keys where !key.hasPrefix("earlier:") {
            let draft = drafts.obj(key)
            guard let route = draftRoute(key, draft) else {
                choices[key] = DraftChoice(route: nil, detail: DraftStrings.cannotOpen)
                continue
            }
            var step = 0
            if route.page == .reading {
                if sessions[route.id] == nil { sessions[route.id] = (try? cached(route.path)) ?? [:] }
                if let session = sessions[route.id], !session.rows("events").isEmpty {
                    guard let card = savedStep(route, draft, session) else {
                        choices[key] = DraftChoice(
                            route: nil, detail: DraftStrings.checkStep)
                        continue
                    }
                    step = card.int("step")
                }
            }
            if let label = draftLabel(route, draft, step: step) {
                labels.append(label)
            } else {
                let fields =
                    route.page == .new ? refreshSiteChoice(draft as? [String: String] ?? [:]) as Record : draft
                choices[key] = DraftChoice(route: route, detail: draftPreview(route, fields))
            }
        }
        for group in Dictionary(grouping: labels, by: \.group).values {
            for sameUnit in Dictionary(grouping: group, by: { $0.serial.lowercased() }).values {
                let calls = Dictionary(grouping: sameUnit, by: \.job).values.compactMap(\.first)
                let repeated = calls.count > 1
                let dates =
                    repeated ? visitDates(calls.map { ["id": $0.job, "opened_at": $0.opened] }, zone) : [:]
                for row in sameUnit {
                    let showSerial = group.count > 1 || row.heading.isEmpty
                    let details = [
                        row.heading, showSerial && !row.serial.isEmpty ? UnitStrings.shortSerial(row.serial) : "",
                        dates[row.job] ?? "", row.note,
                    ]
                    choices[row.key] = DraftChoice(
                        route: row.jobFirst ? Route(.job, row.job) : row.route,
                        detail: details.joinedNonEmpty("\n").fallback(DraftStrings.checkJob))
                }
            }
        }
        // Some drafts have no verified site or share the same work order.
        // Use the displayed order without revealing the contents of either form.
        let groups = Dictionary(grouping: choices.keys) { choices[$0]?.removalContext.lowercased() }
        for keys in groups.values where keys.count > 1 {
            for (index, key) in orderedDraftKeys(keys).enumerated() {
                guard let choice = choices[key] else { continue }
                let position = DraftStrings.position(index + 1, keys.count)
                choices[key] = DraftChoice(route: choice.route, detail: choice.detail + "\n" + position)
            }
        }
        return choices
    }
}
