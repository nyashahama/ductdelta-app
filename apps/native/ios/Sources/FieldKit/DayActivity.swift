import Foundation

/// DayResume already merges pending events into the confirmed log. Compare
/// their device times with the last server event in sequence order.
func dayActivity(_ visit: Record, _ drafts: Record) -> Date? {
    var latest: Date?
    for row in visit.rows("events").reversed() {
        let pending = row.flag("pending")
        guard let saved = timestamp(row.str(pending ? "client_created_at" : "created_at")) else { continue }
        latest = max(latest ?? saved, saved)
        if !pending { break }
    }
    guard !drafts.isEmpty, let card = currentCard(visit), card.str("kind") == "test" else { return latest }
    let reading = Route(.reading, visit.id, visit.str("job_id"), card.int("seq"))
    let draft = drafts.obj(reading.draft)
    guard !draft.str("reading").trimmed.isEmpty, let saved = timestamp(draft.str("_saved_at")) else {
        return latest
    }
    return max(latest ?? saved, saved)
}

extension Workspace {
    func daySavedTime(_ resume: DayResume, now: Date = Date()) -> String {
        guard let saved = dayActivity(resume.visit, drafts) else { return "" }
        return localSavedTime(saved, now)
    }

    func savedDetail(_ route: Route, _ record: Record, now: Date = Date()) -> String {
        guard signedIn, !updateRequired, offline || record.flag("saved"),
            let title = route.savedTitle(record)
        else { return "" }
        guard let saved = timestamp(record.str("_saved_at")) else { return title }
        return [title, localSavedTime(saved, now)].joinedNonEmpty()
    }

    private func localSavedTime(_ saved: Date, _ now: Date) -> String {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: profile.obj("tenant").str("time_zone")) ?? .gmt
        let date = calendar.isDate(saved, inSameDayAs: now) ? "" : "d MMM yyyy, "
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.timeZone = calendar.timeZone
        formatter.dateFormat = date + (calendar.timeZone == .gmt ? "HH:mm 'UTC'" : "HH:mm z")
        return formatter.string(from: saved)
    }
}

extension Route {
    fileprivate func savedTitle(_ row: Record) -> String? {
        guard !id.isEmpty, id == row.id, !row.flag("pending"), !row.flag("refused") else { return nil }
        switch page {
        case .job: return DayStrings.savedJob
        case .unit: return DayStrings.savedUnit
        case .report: return context.isEmpty || context == row.str("job_id") ? ReportStrings.saved : nil
        case .visit, .log:
            guard !context.isEmpty, context == row.str("job_id") else { return nil }
            return page == .visit ? DayStrings.savedVisit : DayStrings.savedLog
        default: return nil
        }
    }

    // A different request succeeding does not refresh the record on screen.
    func markSaved(_ row: Record) -> Record {
        guard !row.flag("saved"), savedTitle(row) != nil else { return row }
        return row.adding(["saved": true])
    }
}
