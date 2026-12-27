import Foundation

let teamDayPath = "/jobs?assigned=anyone&view=day&include=details&limit=50"

extension Workspace {
    // Only a restored, checked account can show its personal first page.
    // A missing or empty directory still needs the normal loading state.
    func savedPersonalDay() async throws -> Record? {
        guard signedIn, !updateRequired else { return nil }
        let page = try await savedDirectoryPage(dayPath)
        return page.rows("items").isEmpty ? nil : page.adding(["saved": true])
    }

    func recheckPersonalDay(_ previous: Record, showing: () -> Bool, publish: (Record) -> Void) async throws {
        let owner = epoch
        try await readDay("me", previous, append: false, request: "") { _, list in
            if epoch == owner && signedIn && !updateRequired && showing() { publish(list) }
        }
    }

    // The selected scope owns the list, its cursor and the visit shortcut.
    // A refresh has no request of its own and must keep that scope.
    func readDay(
        _ current: String, _ previous: Record, append: Bool, request: String,
        publish: (String, Record) -> Void
    ) async throws {
        let requested = append || request.isEmpty ? current == "anyone" : ReadFilter(request).team
        let team = requested && ["lead", "admin"].contains(profile.obj("user").str("role"))
        let assigned = team ? "anyone" : "me"
        let base = team ? teamDayPath : dayPath
        let changed = assigned != current.fallback("me")
        if changed { publish(assigned, [:]) }
        let cursor = append && !changed ? previous.str("next_cursor") : ""
        if append && !changed && cursor.isEmpty { return }
        let path = cursor.isEmpty ? base : base + "&" + query("", [("cursor", cursor)]).dropFirst()
        let account = epoch
        do {
            var page = try await get(path)
            if !cursor.isEmpty {
                // A directory fallback without this server page starts at
                // the beginning. Keep the original cursor for a later retry.
                if page.flag("saved"), !ReadFilter(path).savedCursor, page["ids"] == nil {
                    throw ServiceError("Reconnect to load more jobs.")
                }
                page["items"] = previous.rows("items") + page.rows("items")
                page = try restored(base, page)
                if previous.flag("saved") { page["saved"] = true }
            }
            publish(assigned, page)
        } catch {
            guard account == epoch else { throw error }
            if let issue = error as? ServiceError, [403, 404, 410].contains(issue.status) {
                publish(assigned, [:])
            } else if offline, queue.contains(where: { $0.str("path") == "/v1/jobs" }), cursor.isEmpty {
                publish(assigned, ["items": [Record](), "saved": true])
                return
            } else if !changed, previous["items"] != nil {
                let saved = (try? restored(base, previous).adding(["saved": true])) ?? [:]
                publish(assigned, saved)
            }
            throw error
        }
    }
}

extension FieldModel {
    func loadDay(append: Bool, prepare: (Record) -> Void, request: String = "") async throws {
        results = [:]
        try await workspace.readDay(field("assigned"), record, append: append, request: request) { scope, list in
            set("assigned", scope)
            record = list
            selectDay(list)
        }
        if field("assigned") == "me" { prepare(record) }
    }
}
