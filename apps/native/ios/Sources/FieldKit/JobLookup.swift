import Foundation

struct JobLookup: Hashable {
    let term: String
    let scope: String
    let epoch: Int
    let attempt: Int
    var history = false
    var valid: Bool { history ? term.isEmpty : !term.isEmpty && term.unicodeScalars.count <= 201 }
    var path: String {
        query(
            "/jobs",
            [
                ("assigned", scope), ("q", term), ("view", history ? "history" : ""), ("include", "details"),
                ("limit", "50"),
            ])
    }
}

extension Workspace {
    func jobLookup(_ text: String, _ scope: String, _ attempt: Int, history: Bool = false) -> JobLookup {
        let team = scope == "anyone" && ["lead", "admin"].contains(profile.obj("user").str("role"))
        return JobLookup(
            term: text.trimmed, scope: team ? "anyone" : "me", epoch: epoch, attempt: attempt, history: history)
    }

    private func current(_ key: JobLookup) -> Bool {
        signedIn && !updateRequired && key.valid
            && key == jobLookup(key.term, key.scope, key.attempt, history: key.history)
    }

    // The task belongs to the search field. Keep the keyboard usable while
    // a slow request is in flight. A cancelled task cannot publish a preview.
    func lookupJobs(
        _ key: JobLookup, pause: Int = 250, previewAfter: Int = 400,
        preview: @escaping @MainActor (Record) -> Void
    ) async throws -> Record {
        if !key.history { try await Task.sleep(for: .milliseconds(pause)) }
        try Task.checkCancellation()
        try expireIfNeeded()
        guard current(key) else { throw CancellationError() }
        let local = Task { [weak self] in
            guard let self else { return }
            do {
                try await Task.sleep(for: .milliseconds(offline ? 0 : previewAfter))
                try Task.checkCancellation()
                let saved = try await savedDirectoryPage(key.path)
                try Task.checkCancellation()
                if current(key), saved["items"] != nil { preview(saved) }
            } catch { /* The live request still determines the final state. */  }
        }
        defer { local.cancel() }
        let result = try await get(key.path)
        try Task.checkCancellation()
        guard current(key) else { throw CancellationError() }
        return result
    }

    /// Only jump straight to the report the technician actually selected.
    func historyTarget(_ row: Record, saved: Bool) -> Route {
        if row.str("status") == "closed", !row.flag("pending"), !row.flag("refused"),
            let link = reportOptions(row.id, offline: saved || offline)?.current,
            link.id == row.str("fix_record_id"), link.asset == row.str("asset_id")
        {
            return Route(.report, link.id, link.job)
        }
        return Route(.job, row.id)
    }

    func appendJobs(_ key: JobLookup, _ previous: Record) async throws -> Record {
        guard current(key) else { throw CancellationError() }
        let cursor = previous.str("next_cursor")
        guard !cursor.isEmpty else { return previous }
        let path = key.path + "&" + query("", [("cursor", cursor)]).dropFirst()
        let page = try await get(path)
        try Task.checkCancellation()
        guard current(key) else { throw CancellationError() }
        // Offline paging starts from a saved offset. Never use its first
        // page as a continuation of a server cursor or discard earlier hits.
        if page.flag("saved"), !ReadFilter(path).savedCursor {
            throw ServiceError("Reconnect to load more jobs.")
        }
        let combined = page.adding(["items": previous.rows("items") + page.rows("items")])
        return try restored(key.path, combined)
    }

    // Project a locally chosen site before filtering queued work. An absent
    // page (cleared query or refusal) must also suppress unsubmitted matches.
    func lookupRows(_ key: JobLookup, _ page: Record) -> [Record] {
        guard current(key), page["items"] != nil else { return [] }
        let rows = page.rows("items")
        if key.history { return listJobs(rows, queue, .history, "", true).map(withJobSite) }
        let serverIDs = Set(rows.map(\.id))
        return listJobs(rows, queue, .find, "", true).map(withJobSite).filter {
            serverIDs.contains($0.id) || matchesFieldRecord($0, key.term)
        }
    }
}
