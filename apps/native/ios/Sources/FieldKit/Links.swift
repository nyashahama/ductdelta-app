import Foundation

private func linkID(_ value: String) -> String? {
    guard value.utf8.count == 36, let id = UUID(uuidString: value),
        id.uuidString != "00000000-0000-0000-0000-000000000000"
    else { return nil }
    return id.uuidString.lowercased()
}

extension Workspace {
    /// Resolve only a destination. The normal screen load still enforces access
    /// and refreshes the record. Neither credentials nor form data come from a URL.
    func resolveLink(_ address: String, scheme: String = "ductdelta") async throws -> Route? {
        try expireIfNeeded()
        let prefix = scheme + "://"
        guard signedIn, !updateRequired, !scheme.isEmpty, address.utf8.count <= 100,
            address.hasPrefix(prefix)
        else { return nil }

        // Match the original spelling before any URL decoding or path normalization.
        // Both scheme://job/id and scheme:///job/id are used by mobile senders.
        let raw = address.dropFirst(prefix.count)
        let path = String(raw.first == "/" ? raw.dropFirst() : raw)
        let user = profile.obj("user")
        let lead = ["lead", "admin"].contains(user.str("role"))
        switch path {
        case "": return Route(.day)
        case "library": return Route(.library)
        case "me": return Route(.profile)
        case "profile/about": return Route(.account)
        case "profile/devices": return Route(.devices)
        case "profile/drafts": return Route(.drafts)
        case "find-job": return Route(.find)
        case "history": return Route(.history)
        case "sync", "sync/attention": return Route(.sync)
        case "help": return lead ? Route(.inbox) : nil
        default: break
        }

        let parts = path.components(separatedBy: "/")
        if parts.count == 2, let query = parts[1].firstIndex(of: "?") {
            guard let id = linkID(String(parts[1][..<query])) else { return nil }
            switch (parts[0], String(parts[1][query...])) {
            case ("asset", "?view=history"): return Route(.unit, id, "history")
            case ("fix", "?view=transcript"): return Route(.report, id, "transcript")
            case ("fix", "?view=edit"): return Route(.report, id, "edit")
            default: return nil
            }
        }
        let help = parts.count == 3 && parts[0] == "session" && parts[2] == "help"
        let plan = parts.count == 3 && parts[0] == "job" && parts[2] == "follow-up"
        guard parts.count == 2 || help || plan, let id = linkID(parts[1]) else { return nil }
        switch parts[0] {
        case "job":
            guard plan, !queue.contains(where: { $0.str("resource_id") == id }) else { return Route(.job, id) }
            let job = try await get("/jobs/" + id)
            guard job.id == id else { return nil }
            guard let target = planRoute(job, id), target.context.isEmpty || linkID(target.context) != nil else {
                return Route(.job, id)
            }
            return target
        case "asset": return Route(.unit, id)
        case "fix": return Route(.report, id)
        case "page": return Route(.document, id)
        case "help": return lead ? Route(.reply, id) : nil
        case "manual":
            let unit = try await get("/assets/" + id)
            guard unit.id == id, unit.flag("has_manuals"),
                let model = linkID(unit.str("equipment_model_id"))
            else { return nil }
            return Route(.library, id, model)
        case "session":
            let visit = try await get("/sessions/" + id)
            guard visit.id == id, let parent = linkID(visit.str("job_id")) else { return nil }
            let job = try await get("/jobs/" + parent)
            guard job.id == parent else { return nil }
            guard visitWritable(job, visit, user.id, queue) else { return Route(.job, parent) }
            return help ? Route(.help, id) : Route(.visit, id, parent)
        default: return nil
        }
    }

    // The original confirmer may still edit after a reassignment. Use the
    // authenticated report's job and session, never the current assignment.
    func editLinkIssue(_ report: Record, _ route: Route, _ source: Record? = nil) -> String? {
        if let reason = editAccess(report, route).reason { return reason }
        let job = report.str("job_id")
        let session = report.str("session_id")
        if let source, source.str("job_id") != job || source.str("session_id") != session {
            return "The visit changed. Review the latest report before editing."
        }
        if queue.contains(where: { row in
            let target = row.str("resource_id")
            return target == report.id || target == job || (!session.isEmpty && target == session)
                || row.obj("body").obj("fix_record").id == report.id
        }) {
            return "Sync the outstanding changes before editing this report."
        }
        return nil
    }
}

extension Route {
    // Only the authorized parent can supply a detail's identity.
    func linkDetail(_ record: Record, _ visit: Record) -> Route? {
        guard record.id == id else { return nil }
        if page == .unit && context == "history" { return self }
        guard page == .report, context == "transcript",
            let session = linkID(record.str("session_id")), let job = linkID(record.str("job_id")),
            visit.id == session, visit.str("job_id") == job
        else { return nil }
        return Route(.log, session, job)
    }
}

extension FieldModel {
    func openLink(_ next: Route) async throws {
        let edit = next.page == .report && next.context == "edit"
        guard
            edit || next.page == .report && next.context == "transcript"
                || next.page == .unit && next.context == "history"
        else {
            try await open(next)
            return
        }
        let parent = Route(next.page, next.id)
        let epoch = workspace.epoch
        try await open(parent)
        guard route == parent, workspace.epoch == epoch, workspace.signedIn, !workspace.updateRequired else {
            return
        }
        if edit {
            if let reason = workspace.editLinkIssue(record, parent) {
                notice = reason
                return
            }
            let source = record
            let editor = Route(.edit, parent.id, record.str("asset_id"), record.int("version"))
            do { try await open(editor, keepParent: true) } catch let failure as ServiceError {
                guard route == editor, workspace.epoch == epoch, workspace.signedIn, !workspace.updateRequired
                else { throw failure }
                try await open(parent)
                throw failure
            }
            guard route == editor, workspace.epoch == epoch, workspace.signedIn, !workspace.updateRequired else {
                return
            }
            if let reason = workspace.editLinkIssue(record, editor, source) {
                try await open(parent)
                notice = reason
            }
            return
        }
        guard let detail = next.linkDetail(record, results) else {
            notice = "This visit log is unavailable. Refresh the report to check again."
            return
        }
        try await open(detail, keepParent: true)
    }
}
