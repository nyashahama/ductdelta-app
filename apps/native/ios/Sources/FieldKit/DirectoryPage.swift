import Foundation

extension Workspace {
    func directoryPage(_ base: String, previous: Record, preferSaved: Bool = false) async throws -> Record {
        let filter = ReadFilter(base)
        guard ["/sites", "/assets"].contains(filter.path), filter.cursor.isEmpty else {
            throw ServiceError(CommonStrings.checkDirectory)
        }
        let limit = filter.path == "/sites" ? 200 : 201
        guard filter.term.unicodeScalars.count <= limit else {
            throw ServiceError(CommonStrings.limit(limit))
        }
        let cursor = previous.str("next_cursor")
        let request = cursor.isEmpty ? base : base + "&" + query("", [("cursor", cursor)]).dropFirst()
        let response: Record
        if preferSaved && offline && cursor.isEmpty {
            response = try await savedDirectoryPage(base)
        } else {
            response = try await get(request)
        }
        guard response["items"] != nil else { throw ServiceError(refusal(403, [:]), status: 403) }
        if cursor.isEmpty { return response }
        if response.flag("saved") != previous.flag("saved") {
            throw ServiceError(CommonStrings.offlineSearch)
        }
        let combined = response.adding(["items": previous.rows("items") + response.rows("items")])
        return try restored(base, combined)
    }
}
