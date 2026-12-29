import Foundation

struct ReportOptions {
    let source: ReportLink?
    let current: ReportLink?
    let earlier: [ReportLink]
    let logs: [Record]
    let needsConnection: Bool
}

extension Workspace {
    func reportOptions(_ jobID: String, _ from: Record? = nil, offline savedOnly: Bool? = nil) -> ReportOptions? {
        guard signedIn, !updateRequired, validReportSession(jobID), let context = reportContext(jobID),
            let all = reportHistory(context.job, profile, from, context.blocked)
        else { return nil }
        let local = savedOnly ?? offline
        func available(_ link: ReportLink) -> Bool {
            guard local else { return true }
            guard let saved = try? cached("/fix-records/" + link.id) else { return false }
            return link.verified(saved, profile) != nil
        }
        let current = all.current.flatMap { available($0) ? $0 : nil }
        let earlier = all.earlier.filter(available)
        var missing = earlier.count != all.earlier.count || (from == nil && all.current != nil && current == nil)
        var logs: [Record] = []
        if let from, let confirmed = timestamp(from.str("confirmed_at")) {
            for item in context.job.rows("ended_diagnoses") {
                guard validReportSession(item.id), item.id != from.str("session_id"), item.str("job_id") == jobID,
                    !context.blocked.contains("/sessions/" + item.id),
                    let end = timestamp(item.str("ended_at")), end <= confirmed
                else { continue }
                if local {
                    let saved = try? cached("/sessions/" + item.id)
                    guard saved?.id == item.id, saved?.str("job_id") == jobID else {
                        missing = true
                        continue
                    }
                }
                logs.append(item)
            }
            logs.sort {
                (timestamp($0.str("ended_at")) ?? .distantPast) > (timestamp($1.str("ended_at")) ?? .distantPast)
            }
        }
        return ReportOptions(
            source: all.source, current: current, earlier: earlier, logs: logs, needsConnection: missing)
    }
}
