import Foundation

extension Workspace {
    private func reportRowAllowed(_ row: Record) -> Bool {
        (row["refused"] == nil || row.bool("refused") == false) && (row["version"] == nil || row.int("version") > 0)
            && (row["tenant_id"] == nil || row.str("tenant_id") == profile.obj("tenant").id)
    }

    // A report can outlive a change to the job. Check the account's own copy
    // of the report and never infer its unit from today's assignment.
    private func reportAssetID(_ report: Record) -> String? {
        let job = report.str("job_id")
        let asset = report.str("asset_id")
        guard !updateRequired, validSession(origin, profile), reportRowAllowed(report),
            [report.id, job, asset].allSatisfy(validReportSession),
            let saved = try? cached("/fix-records/" + report.id), reportRowAllowed(saved),
            saved.id == report.id, saved.str("job_id") == job, saved.str("asset_id") == asset
        else { return nil }
        return asset
    }

    private func matchesReportUnit(_ unit: Record, _ id: String) -> Bool {
        guard unit.id == id, reportRowAllowed(unit), !unit.equipment.trimmed.isEmpty,
            unit["site_id"] == nil || validReportSession(unit.str("site_id"))
        else { return false }
        return ["manufacturer_text", "model_text", "serial"].allSatisfy { key in
            guard let value = unit[key] else { return true }
            if key == "serial", value is NSNull { return true }
            guard let text = value as? String, key == "serial" || !text.trimmed.isEmpty else { return false }
            return text.unicodeScalars.count <= 100 && !text.utf8.contains(0)
        }
    }

    func cachedReportUnit(_ report: Record) -> Record {
        guard let id = reportAssetID(report), let unit = try? cached("/assets/" + id),
            matchesReportUnit(unit, id)
        else { return [:] }
        return unit
    }

    @discardableResult func reportUnit(_ report: Record) async throws -> Record {
        try Task.checkCancellation()
        try expireIfNeeded()
        guard let id = reportAssetID(report) else { return [:] }
        let path = "/assets/" + id
        guard let unit = try? cached(path), unit.isEmpty || unit.id == id && reportRowAllowed(unit) else {
            return [:]
        }
        if matchesReportUnit(unit, id) { return unit }
        guard !offline, !report.flag("saved"), reportContext(report.str("job_id"))?.blocked.contains(path) == false
        else { return [:] }
        let generation = epoch
        do {
            _ = try await get(path) { [self] unit in
                !Task.isCancelled && reportAssetID(report) == id && matchesReportUnit(unit, id)
            }
            try Task.checkCancellation()
            guard generation == epoch else { throw CancellationError() }
            return cachedReportUnit(report)
        } catch {
            if error is CancellationError || generation != epoch { throw error }
            try Task.checkCancellation()
            return [:]
        }
    }
}
