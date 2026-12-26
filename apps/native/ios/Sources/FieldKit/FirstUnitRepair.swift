import Foundation

private func firstRepairHistory(_ job: Record) -> Bool {
    let session = job.obj("session")
    return (job["fix_record_id"] == nil || job["fix_record_id"] is NSNull)
        && (job["fix_record_ids"] == nil || job["fix_record_ids"] is NSNull
            || (job["fix_record_ids"] as? [Any])?.isEmpty == true)
        && (job["closed_at"] == nil || job["closed_at"] is NSNull)
        && (job["session"] == nil || job["session"] is NSNull
            || session.str("status") == "abandoned" && session.str("job_id") == job.id
                && validReportSession(session.id))
}

extension Workspace {
    // The draft belongs to the revision the queued selection will produce.
    // Keep the real job version for If-Match and for all other job actions.
    func firstUnitRepairRoute(_ job: Record, closing: Bool = false) -> Route? {
        let id = job.id
        let unit = job.str("asset_id")
        let asset = job.obj("asset")
        let site = asset.str("site_id")
        let user = profile.obj("user").id
        let tenant = profile.obj("tenant").id
        let creation = job.str("pending_creation")
        let selection = job.str("first_unit_link")
        let version = job.int("version")
        func allowed(_ row: Record) -> Bool {
            !row.flag("refused") && (row["tenant_id"] == nil || row.str("tenant_id") == tenant)
        }
        guard signedIn, !updateRequired, validSession(origin, profile), job.flag("pending"),
            !job.flag("cancelling"),
            validReportSession(id), validReportSession(unit), asset.id == unit, validReportSession(selection),
            (1...Int(Int32.max)).contains(version), firstRepairHistory(job),
            [profile, profile.obj("user"), job, asset, job.obj("assignee")].allSatisfy(allowed),
            ["open", "in_progress"].contains(job.str("status")),
            job.str("assigned_to") == user || !closing && !creation.isEmpty && job["assigned_to"] == nil,
            let context = reportContext(id), !context.blocked.contains("/jobs/" + id),
            !context.blocked.contains("/assets/" + unit), !context.blocked.contains("/sites/" + site)
        else { return nil }
        let before = closing ? version - 1 : version
        guard before > 0, before < Int(Int32.max) else { return nil }
        let target = Route(.repair, id, unit, before + 1)
        let saved = context.job
        let session = job.obj("session").id
        let path = "/v1/jobs/" + id
        var rows = queue.filter { row in
            let route = row.str("path")
            let body = row.obj("body")
            return row.str("resource_id") == id || body.str("job_id") == id || route == path
                || route.hasPrefix(path + "/") || route == "/v1/jobs" && body.id == id
                || route == "/v1/assets" && body.id == unit
                || route == "/v1/sites" && !site.isEmpty && body.id == site
                || !session.isEmpty && row.str("resource_id") == session
                    && (route.hasSuffix("/close") || route.hasSuffix("/abandon"))
        }

        // A create may have synced since opening the form. Its receipt must
        // agree on the owner even when the unsent POST omitted assigned_to.
        if !saved.isEmpty {
            guard saved.id == id, assignedWork(saved, user), saved.str("status") == job.str("status"),
                firstRepairHistory(saved), saved.obj("session").id == session, !saved.flag("pending"),
                [saved, saved.obj("assignee"), saved.obj("asset")].allSatisfy(allowed)
            else { return nil }
            if closing && rows.isEmpty {
                guard saved.int("version") == target.version, saved.str("asset_id") == unit,
                    saved.obj("asset").id == unit
                else { return nil }
                return target
            }
            guard saved.int("version") == before, saved.str("asset_id").isEmpty, saved.obj("asset").isEmpty else {
                return nil
            }
        }

        // Only the remaining suffix of create job → create site → create unit
        // → select unit may precede this close in the same dependency group.
        guard
            rows.allSatisfy({
                $0.str("resource_id") == id && $0["error"] == nil && $0.int("status") < 400
                    && allowed($0.obj("body"))
            }),
            let link = rows.popLast(), link.id == selection, link.str("method") == "PATCH",
            link.str("path") == path,
            link.str("if_match") == "\"\(before)\"", link.obj("body").count == 1,
            link.obj("body").str("asset_id") == unit,
            rows.allSatisfy({ $0.str("method") == "POST" })
        else { return nil }
        let preview = link.obj("unit_preview")
        func matches(_ candidate: Record) -> Bool {
            candidate.id == unit && allowed(candidate)
                && ["site_id", "manufacturer_text", "model_text", "serial"].allSatisfy {
                    candidate.str($0).utf8.elementsEqual(asset.str($0).utf8)
                }
        }
        if link["unit_preview"] != nil && !matches(preview) { return nil }
        if rows.last?.str("path") == "/v1/assets" {
            guard let body = rows.popLast()?.obj("body"), matches(body) else { return nil }
            if rows.last?.str("path") == "/v1/sites" {
                guard !site.isEmpty, rows.popLast()?.obj("body").id == site else { return nil }
            }
        } else if preview.isEmpty {
            return nil
        }
        if saved.isEmpty {
            guard before == 1, !creation.isEmpty, let row = rows.popLast(), row.id == creation,
                row.str("path") == "/v1/jobs",
                row.obj("body").id == id, row.obj("body").str("asset_id").isEmpty,
                row.obj("body")["assigned_to"] == nil || row.obj("body").str("assigned_to") == user,
                job.str("status") == "open",
                firstRepairHistory(row.obj("body"))
            else { return nil }
        }
        return rows.isEmpty ? target : nil
    }
}
