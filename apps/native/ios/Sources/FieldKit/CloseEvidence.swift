import Foundation

struct CloseEvidence {
    let visit: Record
    let refused: Bool
}

extension Workspace {
    /// The server can acknowledge or refuse a queued decision while the form
    /// is open. Use the account journal and the latest matching visit together.
    func closeEvidence(_ route: Route, _ displayed: Record) throws -> CloseEvidence {
        try expireIfNeeded()
        let changed = ServiceError(
            "The assignment, equipment or visit changed. Return to the work order to review it.")
        guard signedIn, !updateRequired, route.page == .repair, route.id == displayed.id else { throw changed }
        if displayed.flag("pending") {
            guard firstUnitRepairRoute(displayed, closing: true) == route else { throw changed }
            return CloseEvidence(visit: [:], refused: false)
        }
        let job = try cached(route.path)
        let summary = job.obj("session")
        let previous = displayed.obj("session")
        let active = ["active", "concluded"]
        guard job.id == route.id, job.int("version") == route.version,
            assignedWork(job, profile.obj("user").id), !route.context.isEmpty,
            job.str("asset_id") == route.context, job.obj("asset").id == route.context,
            summary.id == previous.id,
            active.contains(summary.str("status")) == active.contains(previous.str("status")),
            job.strings("fix_record_ids") == displayed.strings("fix_record_ids"),
            job.str("fix_record_id") == displayed.str("fix_record_id"),
            !queue.contains(where: {
                $0.str("resource_id") == route.id && !separateCancellation($0, route.id) && !previousClose($0, job)
            })
        else { throw changed }
        guard active.contains(summary.str("status")) else { return CloseEvidence(visit: [:], refused: false) }
        guard validReportSession(summary.id), summary.str("job_id") == route.id else { throw changed }
        let rows = queue.filter { $0.str("resource_id") == summary.id }
        guard !rows.contains(where: { $0.str("path").hasSuffix("/close") || $0.str("path").hasSuffix("/abandon") })
        else { throw changed }
        let cachedVisit = try cached("/sessions/" + summary.id)
        var visit: Record
        if cachedVisit.isEmpty {
            visit = displayVisit(["id": summary.id, "job_id": route.id, "missing": true])
        } else {
            guard visitWritable(job, cachedVisit, profile.obj("user").id, queue) else { throw changed }
            visit = displayVisit(keepingSteps(cachedVisit, summary))
            if missingStep(visit) { visit["missing"] = true }
        }
        return CloseEvidence(visit: visit, refused: rows.contains { $0["error"] != nil })
    }
}

func validReportSession(_ id: String) -> Bool {
    id.range(of: #"^[A-Za-z0-9_-]{1,100}\z"#, options: .regularExpression) != nil
}

extension FieldModel {
    func reconcileRepair() throws {
        let latest = try workspace.closeEvidence(route, record)
        results = latest.visit
        let reviewed = reviewRepair(fields, evidenceKey, stopped || results.flag("missing"))
        let changed = fields != reviewed
        if changed {
            // Never present a withdrawn suggestion if persistence fails.
            fields = reviewed
            try workspace.saveDraft(route.draft, fields: reviewed)
        }
        if latest.refused {
            throw ServiceError("A visit change needs attention. Review it in Sync before closing this job.")
        }
        if changed {
            throw ServiceError("The visit changed. Review the evidence and choose the service result again.")
        }
    }
}
