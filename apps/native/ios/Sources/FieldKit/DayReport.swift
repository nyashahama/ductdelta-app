import Foundation

struct DayReport: Equatable {
    let title: String
    let link: ReportLink
}

extension Workspace {
    func dayReport(_ list: Record, now: Date = Date()) -> DayReport? {
        let rows = list.rows("items")
        let user = profile.obj("user").id
        guard !rows.isEmpty, !list.flag("refused"), !updateRequired, validSession(origin, profile, now: now),
            chooseDayJob(rows, user, queue) == nil
        else { return nil }
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: profile.obj("tenant").str("time_zone")) ?? .gmt
        let start = calendar.startOfDay(for: now)
        let pending = Set(
            queue.flatMap { [$0.str("resource_id"), $0.obj("body").obj("fix_record").id] }.filter { !$0.isEmpty })

        // Appended pages may overlap. A newer open or reassigned row retires
        // every older closure, even if it has no report of its own.
        let groups = Dictionary(grouping: rows, by: \.id)
        let candidates = groups.values.compactMap { group -> (Date, Record)? in
            guard let row = group.max(by: { $0.int("version") < $1.int("version") }),
                row.str("status") == "closed", row.str("assigned_to") == user, !pending.contains(row.id),
                let date = timestamp(row.str("closed_at")), date >= start, date <= now
            else { return nil }
            return (date, row)
        }.sorted { ($0.0, $0.1.id) > ($1.0, $1.1.id) }

        let dayKey = ReadFilter(dayPath).key
        for (_, row) in candidates {
            let version = row.int("version")
            guard let context = reportContext(row.id), !context.blocked.contains(dayKey),
                context.job.int("version") == version, context.job.str("closed_at") == row.str("closed_at"),
                !context.job.flag("pending"), !pending.contains(context.job.obj("session").id),
                let link = reportOptions(row.id, offline: false)?.current, !pending.contains(link.id),
                groups[row.id]?.allSatisfy({ other in
                    other.int("version") < version
                        || (!other.flag("pending") && !other.flag("refused")
                            && other.str("closed_at") == row.str("closed_at")
                            && reportHistory(other, profile)?.current == link)
                }) == true
            else { continue }

            // Only this report can be opened here. Leave earlier reports on disk.
            if offline || list.flag("saved") || row.flag("saved") {
                guard let saved = try? cached("/fix-records/" + link.id), link.verified(saved, profile) != nil,
                    saved["current_for_job"] == nil || saved.flag("current_for_job")
                else { continue }
            }
            let job = row.adding(row.obj("details"))
            let title = [job.str("external_ref").trimmed, visitUnit(job.obj("asset")).title].joinedNonEmpty()
            return DayReport(title: title, link: link)
        }
        return nil
    }
}
