import Foundation

private func manualSnippet(_ text: String, _ query: String) -> String {
    let flat = text.split(whereSeparator: \.isWhitespace).joined(separator: " ")
    let term = query.split(whereSeparator: \.isWhitespace).joined(separator: " ")
    guard let match = flat.range(of: term, options: .caseInsensitive) else { return String(flat.prefix(140)) }
    // Prefer a nearby sentence or word boundary to keep a part number intact.
    let prefix = flat[..<match.lowerBound]
    let sentence =
        [". ", "? ", "! "].compactMap { prefix.range(of: $0, options: .backwards)?.upperBound }.max()
        ?? flat.startIndex
    let word = prefix.lastIndex(of: " ").map { flat.index(after: $0) } ?? flat.startIndex
    let start = prefix[sentence...].count <= 18 ? sentence : prefix[word...].count <= 18 ? word : match.lowerBound
    let end = flat.index(match.upperBound, offsetBy: 70, limitedBy: flat.endIndex) ?? flat.endIndex
    return (start > sentence ? "…" : "") + String(flat[start..<end]) + (end < flat.endIndex ? "…" : "")
}

// Pages can be shared by several equipment models. Keep one copy of each
// page and replace the model's membership, codes and parts as one snapshot.
struct ManualIndex {
    let models: [Record]
    let byID: [String: Record]
    init(_ saved: Record = [:]) {
        models = saved.rows("models")
        byID = saved["pages"] as? [String: Record] ?? [:]
    }
    var snapshot: Record { ["models": models, "pages": byID] }
    func page(_ id: String) -> Record { byID[id] ?? [:] }
    func model(_ id: String) -> Record { models.first { $0.id == id } ?? [:] }
    func pages(_ modelID: String = "", _ document: String = "") -> [Record] {
        let all = modelID.isEmpty ? Array(byID.values) : model(modelID).strings("ids").compactMap { byID[$0] }
        return all.filter { document.isEmpty || $0.str("document_id") == document }.sorted {
            let lhs = ($0.str("document_title"), $0.str("document_id"), $0.int("number"))
            let rhs = ($1.str("document_title"), $1.str("document_id"), $1.int("number"))
            return lhs < rhs
        }
    }
    func exact(_ modelID: String, _ document: String, _ number: Int) -> Record? {
        guard number > 0, !document.isEmpty else { return nil }
        let candidates = pages(modelID, document).filter { $0.int("number") == number }
        return candidates.count == 1 ? candidates[0] : nil
    }
    func neighbour(_ id: String, _ delta: Int, modelID: String = "") -> Record? {
        guard let item = byID[id], delta == -1 || delta == 1 else { return nil }
        return exact(modelID, item.str("document_id"), item.int("number") + delta)
    }
    func matches(_ modelID: String, _ text: String, _ kind: String, _ document: String = "") -> [Record] {
        let selection = models.filter { modelID.isEmpty || $0.id == modelID }
        let scope = pages(modelID, document).filter { kind.isEmpty || $0.str("kind") == kind }
        let ids = Set(scope.map(\.id))
        let query = text.trimmed
        func contains(_ value: String) -> Bool { value.range(of: query, options: .caseInsensitive) != nil }
        func exact(_ row: Record) -> Bool {
            !query.isEmpty
                && (row.str("code").caseInsensitiveCompare(query) == .orderedSame
                    || row.str("part_number").caseInsensitiveCompare(query) == .orderedSame)
        }
        func references(_ key: String, _ identifier: String, _ detail: String) -> [Record] {
            var seen = Set<String>()
            var rows = [Record]()
            for model in selection {
                for row in model.rows(key) {
                    // Another model may have refreshed this page since this reference was saved.
                    guard let page = byID[row.str("page_id")], ids.contains(page.id),
                        page.str("document_id") == row.str("document_id"),
                        page.int("number") == row.int("page_number"),
                        seen.insert(row.id).inserted
                    else { continue }
                    guard
                        query.isEmpty || contains(row.str(identifier)) || contains(row.str(detail))
                            || row.strings("probable_causes").contains(where: contains)
                    else { continue }
                    rows.append(
                        row.adding(["kind": page.str("kind"), "document_title": page.str("document_title")]))
                }
            }
            func rank(_ row: Record) -> (Int, String, String, Int, String) {
                (
                    exact(row) ? 0 : 1, row.str(identifier).lowercased(), row.str("document_title"),
                    row.int("page_number"), row.id
                )
            }
            return rows.sorted { rank($0) < rank($1) }
        }
        let codes = references("fault_codes", "code", "meaning")
        let parts = references("parts", "part_number", "description")
        let hits = scope.compactMap { page -> Record? in
            if query.isEmpty { return page }
            let body = page.str("text")
            guard contains(body) || contains(page.str("document_title")) else { return nil }
            var hit = page
            hit["text"] = nil
            hit["snippet"] = manualSnippet(body, query)
            return hit
        }
        // Keep pages visible even when a long code or parts list spans several batches.
        var results = [Record]()
        let limit = 20
        for offset in stride(from: 0, to: max(codes.count, parts.count, hits.count), by: limit) {
            let rows = codes.dropFirst(offset).prefix(limit) + parts.dropFirst(offset).prefix(limit)
            results += rows.filter(exact)
            results += rows.filter { !exact($0) }
            results += hits.dropFirst(offset).prefix(limit)
        }
        return results
    }
    func removing(page id: String) -> ManualIndex {
        let kept = models.map { model -> Record in
            guard model.strings("ids").contains(id) else { return model }
            return model.adding([
                "ids": model.strings("ids").filter { $0 != id }, "checked": 0,
                "parts": model.rows("parts").filter { $0.str("page_id") != id },
                "fault_codes": model.rows("fault_codes").filter { $0.str("page_id") != id },
            ])
        }
        return ManualIndex(["models": kept, "pages": byID.filter { $0.key != id }])
    }
    func accept(_ bundle: Record, model id: String, title: String) throws -> ManualIndex {
        let invalid = ServiceError(
            "These references don't match the unit or source pages. Refresh the unit and try again.")
        guard !id.isEmpty, bundle.str("equipment_model_id") == id, let items = bundle["pages"] as? [Record],
            bundle["fault_codes"] is [Record], bundle["parts"] is [Record]
        else { throw invalid }
        var fresh = [String: Record]()
        var positions = Set<String>()
        for var item in items {
            let number = item.int("number")
            let document = item.str("document_id")
            guard !item.id.isEmpty, !document.isEmpty, number > 0, number < Int.max,
                item["warnings"] is [String], item["text"] is String, !item.str("document_title").isEmpty,
                fresh[item.id] == nil, positions.insert(document + "#" + String(number)).inserted
            else { throw invalid }
            if let old = byID[item.id], old.str("document_id") != document || old.int("number") != number {
                throw invalid
            }
            item["scan"] = !item.str("image_url").isEmpty
            item.removeValue(forKey: "image_url")
            fresh[item.id] = item
        }
        var entry: Record = [
            "id": id, "title": title, "checked": Int(Date().timeIntervalSince1970), "ids": items.map(\.id),
        ]
        for key in ["parts", "fault_codes"] {
            entry[key] = try bundle.rows(key).map { row -> Record in
                guard !row.id.isEmpty, let source = fresh[row.str("page_id")],
                    source.str("document_id") == row.str("document_id"),
                    source.int("number") == row.int("page_number")
                else { throw invalid }
                return row.adding(["kind": source.str("kind"), "document_title": source.str("document_title")])
            }
        }
        let remaining = models.filter { $0.id != id }
        let shared = Set(remaining.flatMap { $0.strings("ids") })
        let pages = byID.filter { shared.contains($0.key) }.merging(fresh) { _, new in new }
        return ManualIndex(["models": [entry] + remaining, "pages": pages])
    }
}

struct Scan {
    let id: String
    let bytes: Int
    let used: Int
    var saved: Record { ["id": id, "bytes": bytes, "used": used] }
}

func scanEvictions(_ scans: [Scan], _ bytes: Int, protected: Set<String>, limit: Int = 250_000_000) -> [String]? {
    guard bytes > 0, bytes <= limit else { return nil }
    var over = scans.reduce(bytes) { $0 + $1.bytes } - limit
    var removed = [String]()
    if over <= 0 { return [] }
    for scan in scans.sorted(by: { ($0.used, $0.id) < ($1.used, $1.id) }) where !protected.contains(scan.id) {
        removed.append(scan.id)
        over -= scan.bytes
        if over <= 0 { return removed }
    }
    return nil
}
