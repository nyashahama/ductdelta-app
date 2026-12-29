import Foundation

extension Workspace {
    /// A saved draft names a session, but it doesn't establish who can work on it.
    func loadHelp(_ id: String, while current: @escaping () -> Bool = { true }) async throws -> Record {
        let changed = ServiceError(LeadStrings.checkVisit, status: 403)
        guard validReportSession(id) else { throw changed }
        let generation = epoch
        let user = profile.obj("user").id
        let tenant = profile.obj("tenant").id
        func inScope(_ row: Record) -> Bool {
            !row.flag("refused") && (row["tenant_id"] == nil || row.str("tenant_id") == tenant)
        }
        let path = "/sessions/" + id
        let history = path + "/help"
        let visit = try await get(path, while: current) {
            $0.id == id && validReportSession($0.str("job_id")) && inScope($0)
        }
        let parent = visit.str("job_id")
        guard visit.id == id, validReportSession(parent), inScope(visit) else { throw changed }
        let jobPath = "/jobs/" + parent
        let job: Record
        if visit.flag("saved") && offline {
            job = try cached(jobPath)
        } else {
            job = try await get(jobPath, while: current) { $0.id == parent && inScope($0) }
        }
        try Task.checkCancellation()
        let unit = job.str("asset_id")

        // The queue and assignment can both change during the history request.
        func allowed(checkHistory: Bool = false) -> Bool {
            guard generation == epoch, signedIn, !updateRequired, validSession(origin, profile),
                validReportSession(unit), let context = reportContext(parent),
                !context.blocked.contains("/assets/" + unit),
                !checkHistory || !context.blocked.contains(history),
                let current = try? cached(path), current.id == id
            else { return false }
            let order = context.job
            let summary = order.obj("session")
            return order.id == parent && order.str("asset_id") == unit && !order.flag("pending") && inScope(order)
                && inScope(current) && inScope(summary) && visitWritable(order, current, user, queue)
                && visitWritable(order, summary, user, [])
        }
        func belongs(_ row: Record) -> Bool {
            inScope(row) && validReportSession(row.id) && row.str("requested_by") == user
                && row.str("session_id") == id && row.str("job_id") == parent
        }
        func saved() throws -> Record {
            let answers = try cached(history).rows("requests").filter(belongs)
            return helpCopy(["requests": answers], id, user)
        }

        // Missing history permits a first offline draft. A refusal never does.
        let local = visit.flag("saved") || job.flag("saved")
        guard allowed(checkHistory: local) else { throw changed }
        if local { return try saved() }
        let result: Record
        do {
            result = try await get(history, while: current) { data in
                guard data.bool("active") != nil, let rows = data["requests"] as? [Record] else { return false }
                return inScope(data) && data.rows("recipients").allSatisfy(inScope) && rows.allSatisfy(belongs)
                    && allowed()
            }
        } catch is URLError where offline {
            // Connectivity may have failed after both parents were refreshed.
            result = ["saved": true]
        }
        try Task.checkCancellation()
        try expireIfNeeded()
        guard allowed(checkHistory: true) else { throw changed }
        return result.flag("saved") ? try saved() : result
    }
}
