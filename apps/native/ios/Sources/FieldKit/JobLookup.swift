import Foundation

struct JobLookup: Hashable {
    let term: String
    let scope: String
    let epoch: Int
    let attempt: Int
    var valid: Bool { !term.isEmpty && term.unicodeScalars.count <= 201 }
    var path: String {
        query("/jobs", [("assigned", scope), ("q", term), ("include", "details"), ("limit", "50")])
    }
}

extension Workspace {
    func jobLookup(_ text: String, _ scope: String, _ attempt: Int) -> JobLookup {
        let team = scope == "anyone" && ["lead", "admin"].contains(profile.obj("user").str("role"))
        return JobLookup(term: text.trimmed, scope: team ? "anyone" : "me", epoch: epoch, attempt: attempt)
    }

    private func current(_ key: JobLookup) -> Bool {
        signedIn && !updateRequired && key.valid && key == jobLookup(key.term, key.scope, key.attempt)
    }

    // The task belongs to the search field. Keep the keyboard usable while
    // a slow request is in flight. A cancelled task cannot publish a preview.
    func lookupJobs(
        _ key: JobLookup, pause: Int = 250, previewAfter: Int = 400,
        preview: @escaping @MainActor (Record) -> Void
    ) async throws -> Record {
        try await Task.sleep(for: .milliseconds(pause))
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

    // Project a locally chosen site before filtering queued work. An absent
    // page (cleared query or refusal) must also suppress unsubmitted matches.
    func lookupRows(_ key: JobLookup, _ page: Record) -> [Record] {
        guard current(key), page["items"] != nil else { return [] }
        let rows = page.rows("items")
        let serverIDs = Set(rows.map(\.id))
        return listJobs(rows, queue, .find, "", true).map(withJobSite).filter {
            serverIDs.contains($0.id) || matchesFieldRecord($0, key.term)
        }
    }
}
