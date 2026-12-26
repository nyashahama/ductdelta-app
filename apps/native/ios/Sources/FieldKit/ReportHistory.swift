import Foundation

// The API scopes jobs and repairs to the signed-in company. Bind a selection
// to that account too, so a delayed read cannot cross an account change.
struct ReportLink: Equatable {
    let id, job, asset: String
    let number, total: Int
    let current: Bool
    fileprivate let scope: String
    var label: String { "Report \(number) of \(total)" }

    func verified(_ record: Record, _ profile: Record) -> Record? {
        guard reportScope(profile) == scope, record.id == id, record.str("job_id") == job,
            record.str("asset_id") == asset, sameCompany(record, profile), !record.flag("refused")
        else { return nil }
        // A cached copy may predate reopening. Never promote it to current.
        return current ? record : record.adding(["current_for_job": false])
    }
}

struct ReportHistory: Equatable {
    let current, source: ReportLink?
    let earlier: [ReportLink]
}

private func reportScope(_ profile: Record) -> String? {
    let origin = profile.str("origin")
    guard !origin.isEmpty, validReportSession(profile.obj("tenant").id), validReportSession(profile.obj("user").id)
    else { return nil }
    return profileScope(origin, profile)
}

private func sameCompany(_ row: Record, _ profile: Record) -> Bool {
    row["tenant_id"] == nil || row.str("tenant_id") == profile.obj("tenant").id
}

// Use the complete job detail before removing inaccessible or unsaved reports.
// Number from the oldest confirmation, regardless of which report is open.
func reportHistory(
    _ assignment: Record, _ profile: Record, _ fromReport: Record? = nil,
    _ blocked: Set<String> = []
) -> ReportHistory? {
    guard let scope = reportScope(profile), let job = try? checkedJob(assignment) else { return nil }
    let owner = profile.obj("user").id
    let asset = job.str("asset_id")
    let status = job.str("status")
    let unit = job.obj("asset")
    let assignee = job.obj("assignee")
    let latest = job.str("fix_record_id")
    guard validReportSession(job.id), validReportSession(asset), job.str("assigned_to") == owner,
        assignment.str("assigned_to") == owner, assignment.str("asset_id") == asset,
        assignment.str("status") == status,
        job["asset"] == nil || unit.id == asset, job["assignee"] == nil || assignee.id == owner,
        assignee["active"] == nil || assignee.flag("active"),
        [assignment, job, unit, assignee].allSatisfy({ sameCompany($0, profile) }),
        ["closed", "open", "in_progress"].contains(status), !job.flag("refused"),
        !blocked.contains("/jobs/" + job.id), !blocked.contains("/assets/" + asset)
    else { return nil }

    // Legacy details can carry just the single explicit latest ID. A malformed
    // or contradictory list must never fall back to that shortcut.
    let ids = job["fix_record_ids"] == nil ? [latest] : job.strings("fix_record_ids")
    guard ids.first == latest, Set(ids.map { $0.lowercased() }).count == ids.count,
        ids.allSatisfy({ validReportSession($0) && !blocked.contains("/fix-records/" + $0) })
    else { return nil }
    let closed = status == "closed"
    func link(_ index: Int) -> ReportLink {
        ReportLink(
            id: ids[index], job: job.id, asset: asset, number: ids.count - index, total: ids.count,
            current: closed && index == 0, scope: scope)
    }
    var start = closed ? 1 : 0
    var source: ReportLink?
    if let fromReport {
        guard let index = ids.firstIndex(of: fromReport.id),
            link(index).verified(fromReport, profile) != nil
        else { return nil }
        source = link(index)
        start = index + 1
    }
    return ReportHistory(current: closed ? link(0) : nil, source: source, earlier: (start..<ids.count).map(link))
}
