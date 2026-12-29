import Foundation

/// Bind confirmation to the exact refusal, including the upload and reading
/// recovery copy. Queue position can change when other visits finish sending.
struct RefusedEvent: Hashable {
    let id: String
    fileprivate let owner: String, epoch: Int, snapshot: Data, held: Set<String>

    func remaining(_ queue: [Record]) -> [Record] {
        queue.compactMap { row in
            if row.id == id { return nil }
            guard held.contains(row.id) else { return row }
            var next = row
            next.removeValue(forKey: "error")
            next.removeValue(forKey: "status")
            return next
        }
    }
}

private func visitEvent(_ row: Record, _ visit: String) -> Bool {
    let body = row.obj("body")
    let kind = body.str("kind")
    return validReportSession(row.id) && validReportSession(body.id) && row.str("method") == "POST"
        && row.str("path") == "/v1/sessions/\(visit)/events" && body.obj("payload").int("v") == 1
        && ["answer", "reading", "skip", "feedback", "correction", "photo", "audio", "note"].contains(kind)
        && (row["blob"] == nil || (["photo", "audio"].contains(kind) && row.str("blob") == kind))
}

extension Workspace {
    func refusedEvent(_ row: Record) -> RefusedEvent? {
        let visit = row.str("resource_id")
        let status = row.int("status")
        guard !row.str("error").trimmed.isEmpty, validReportSession(visit),
            visitEvent(row, visit) || EndRequest(row) != nil,
            ((400...499).contains(status) && ![401, 408, 424, 426, 429].contains(status))
                || (row["status"] == nil && row["blob"] != nil),
            signedIn, !updateRequired, validSession(origin, profile), let owner = profileScope(origin, profile),
            Set(queue.map(\.id)).count == queue.count
        else { return nil }
        let group = queue.filter { $0.str("resource_id") == visit }
        guard let index = group.firstIndex(where: { $0["error"] != nil }), group[index].id == row.id,
            let snapshot = try? JSONSerialization.data(withJSONObject: row, options: .sortedKeys),
            (try? JSONSerialization.data(withJSONObject: group[index], options: .sortedKeys)) == snapshot
        else { return nil }

        // Only standalone observations can resume. A correction, step answer,
        // decision or close may rely on the refused evidence. Earlier imported
        // queues store the 424 explicitly. Native replay leaves it pending.
        var held = Set<String>()
        for next in group.dropFirst(index + 1) {
            if next["error"] != nil && next.int("status") != 424 { break }
            let body = next.obj("body")
            guard visitEvent(next, visit), ["note", "photo", "audio"].contains(body.str("kind")),
                body.obj("payload")["for_card_seq"] == nil
            else { return nil }
            if next.int("status") == 424 { held.insert(next.id) }
        }
        return RefusedEvent(id: row.id, owner: owner, epoch: epoch, snapshot: snapshot, held: held)
    }
}
