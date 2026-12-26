import Foundation

struct StagedEdit {
    let route: Route
    let source: Record
    let fields: [String: String]
    let row: Record
    let generation: Int
    var key: String { row.id }
}

struct EditOutcome {
    let accepted: Bool
    let reason: String
    let current: Record
}

private func journalText(_ record: Record) throws -> String {
    let bytes = try JSONSerialization.data(withJSONObject: record, options: [.sortedKeys, .withoutEscapingSlashes])
    return String(decoding: bytes, as: UTF8.self)
}

private let changedReport = "Another edit was saved. Copy your edits before opening the latest report."
private let refusedEdit = "This report can no longer be edited. Copy your edits before opening the latest report."
private let unconfirmedEdit = "Couldn’t confirm the change. Your edits are saved on this phone."

extension Workspace {
    func readableReport(_ report: Record, _ id: String) -> Bool {
        let tenant = profile.obj("tenant").id
        return signedIn && !updateRequired && !tenant.isEmpty && report.id == id && validEditID(id)
            && validEditID(report.str("job_id")) && validEditID(report.str("asset_id"))
            && (report["tenant_id"] == nil || report.str("tenant_id") == tenant)
            && (report["refused"] == nil || report.bool("refused") == false)
    }

    func newerReport(_ candidate: Record, _ source: Record) -> Bool {
        guard readableReport(candidate, source.id), candidate.int("version") > source.int("version"),
            !candidate.str("root_cause").trimmed.isEmpty,
            ["job_id", "asset_id", "confirmed_by"].allSatisfy({ candidate.str($0) == source.str($0) })
        else { return false }
        if source.str("session_id").isEmpty {
            return candidate["session_id"] == nil || candidate["session_id"] is NSNull
        }
        return source.str("session_id") == candidate.str("session_id")
    }

    /// Persist the complete form and retry identity before the write. Edits are
    /// interactive and never placed in the automatic background sync queue.
    func stageEdit(_ route: Route, _ report: Record, _ fields: [String: String], _ body: Record) throws
        -> StagedEdit
    {
        try expireIfNeeded()
        guard route.page == .edit else { throw ServiceError(refusedEdit) }
        if let reason = editLinkIssue(report, route) { throw ServiceError(reason) }
        var row = try editChange(report, body)
        let patch = try journalText(body)
        let source = try journalText(row.obj("edit_source"))
        let previous = drafts.obj(route.draft)
        let key = previous.str("_editRequest")
        if UUID(uuidString: key) != nil, previous.str("_editBody").utf8.elementsEqual(patch.utf8),
            previous.str("_editSource") == source
        {
            row["id"] = key
            row["idempotency_key"] = key
        }
        var saved = fields
        saved["_editRequest"] = row.id
        saved["_editBody"] = patch
        saved["_editSource"] = source
        try saveDraft(route.draft, fields: saved)
        return StagedEdit(route: route, source: report, fields: saved, row: row, generation: epoch)
    }

    func sendEdit(_ edit: StagedEdit) async throws -> EditOutcome {
        let route = edit.route
        let report = edit.source
        func check() throws {
            try expireIfNeeded()
            guard edit.generation == epoch, signedIn, !updateRequired,
                drafts[route.draft] as? [String: String] == edit.fields
            else { throw CancellationError() }
        }
        try check()
        if let reason = editLinkIssue(report, route) { throw ServiceError(reason) }
        let reply: Record
        do {
            reply = try await request(
                route.path, method: "PATCH", body: edit.row.obj("body"),
                key: edit.key, version: route.version)
        } catch let failure as ServiceError where [403, 404, 410, 412].contains(failure.status) {
            try check()
            var latest = failure.status == 412 ? failure.current : [:]
            if !newerReport(latest, report) {
                latest = (try? await get(route.path, save: false)) ?? [:]
                try check()
            }
            if !newerReport(latest, report) { latest = [:] }
            return EditOutcome(
                accepted: false, reason: failure.status == 412 ? changedReport : refusedEdit, current: latest)
        }
        try check()
        guard newerReport(reply, report), validReceipt(edit.row, reply, user: profile.obj("user").id),
            try rememberReceipt(edit.row, reply)
        else { throw ServiceError(unconfirmedEdit) }
        try saveDraft(route.draft, fields: nil)
        return EditOutcome(accepted: true, reason: "", current: reply)
    }
}
