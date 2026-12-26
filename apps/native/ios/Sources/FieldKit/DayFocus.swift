import Foundation

/// Keep the selected ID only if its latest assignment is still available.
/// Otherwise follow the server's Day order, including across appended pages.
func chooseDayJob(_ jobs: [Record], _ user: String, _ changes: [Record], _ selectedJobID: String? = nil) -> Record?
{
    func current(_ rows: [Record]) -> Record? {
        guard let version = rows.map({ $0.int("version") }).max() else { return nil }
        var result: Record?
        for row in rows where row.int("version") == version {
            guard row.str("status") == "in_progress", row.str("assigned_to") == user,
                !row.flag("pending"), !row.flag("refused"), var job = try? checkedJob(row),
                job.int("version") == version, job.str("status") == row.str("status"),
                job.str("asset_id") == row.str("asset_id")
            else { return nil }
            let visit = job.obj("session")
            guard visitWritable(job, visit, user, changes),
                !changes.contains(where: { $0.str("resource_id") == visit.id && $0["error"] != nil })
            else { return nil }
            if let prior = result {
                let summary = prior.obj("session")
                guard summary.id == visit.id, prior.str("asset_id") == job.str("asset_id") else { return nil }
                job["session"] = keepingSteps(visit, summary)
            }
            result = job
        }
        return result
    }

    var grouped = Dictionary(grouping: jobs, by: \.id)
    if let selectedJobID, let rows = grouped.removeValue(forKey: selectedJobID), let job = current(rows) {
        return job
    }
    for row in jobs {
        if let rows = grouped.removeValue(forKey: row.id), let job = current(rows) { return job }
    }
    return nil
}
