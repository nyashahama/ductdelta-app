import Foundation

let dayPath = "/jobs?assigned=me&view=day&include=details&limit=50"
let historyPath = "/jobs?assigned=me&view=history&include=details&limit=50"

func query(_ path: String, _ params: [(String, String)]) -> String {
    var parts = URLComponents()
    parts.path = path
    let values = params.filter { !$0.1.isEmpty }
    if !values.isEmpty { parts.queryItems = values.map { URLQueryItem(name: $0.0, value: $0.1) } }
    return (parts.string ?? path).replacingOccurrences(of: "+", with: "%2B")
}

func profileScope(_ origin: String, _ profile: Record) -> String? {
    let user = profile.obj("user"), tenant = profile.obj("tenant")
    guard !user.id.isEmpty, !tenant.id.isEmpty, user.flag("active"),
          ["lead", "admin", "tech"].contains(user.str("role")) else { return nil }
    return [origin, tenant.id, user.id].joined(separator: "|")
}

func timestamp(_ text: String) -> Date? {
    let formatter = ISO8601DateFormatter()
    if let date = formatter.date(from: text) { return date }
    formatter.formatOptions.insert(.withFractionalSeconds)
    return formatter.date(from: text)
}

func validSession(_ origin: String, _ profile: Record, now: Date = Date()) -> Bool {
    guard profileScope(origin, profile) != nil, profile.str("origin") == origin,
          !profile.str("token").isEmpty, let end = timestamp(profile.str("expires_at")) else { return false }
    return end > now
}

func change(_ resource: String, _ path: String, _ body: Record, method: String = "POST", version: Int = 0) -> Record {
    let key = uuid7()
    var row: Record = ["id": key, "resource_id": resource, "path": "/v1" + path,
                       "method": method, "body": body, "idempotency_key": key]
    if version > 0 { row["if_match"] = "\"\(version)\"" }
    return row
}

func event(_ session: String, _ kind: String, _ payload: Record) -> Record {
    change(session, "/sessions/\(session)/events", [
        "id": uuid7(), "kind": kind, "client_created_at": ISO8601DateFormatter().string(from: Date()),
        "payload": payload.adding(["v": 1])
    ])
}

func refusal(_ status: Int, _ problem: Record) -> String {
    switch status {
    case 401: return "Your session ended. Sign in again to access your work."
    case 403: return "You no longer have access to this record."
    case 404: return "This record is no longer available."
    case 409, 412: return "This record changed. Review the latest version before trying again."
    case 426: return "Update DuctDelta to continue."
    case 429: return "Too many requests. Wait a moment before trying again."
    case 500...599: return "The service is temporarily unavailable."
    default:
        let errors = problem.rows("errors").map { $0.str("message") }.joinedNonEmpty("\n")
        if !errors.isEmpty { return errors }
        return problem.str("detail").isEmpty ? "Check your entries and try again." : problem.str("detail")
    }
}

// Missing or duplicate receipts have an uncertain outcome. Keep the original IDs for replay.
func reconcile(_ queue: [Record], _ results: [Record]) -> [Record] {
    let receipts = Dictionary(grouping: results, by: \.id)
    return queue.compactMap { row in
        guard let matches = receipts[row.id], matches.count == 1, let receipt = matches.first else { return row }
        let status = receipt.int("status")
        switch status {
        case 200...299: return validReceipt(row,receipt.obj("body")) ? nil : row
        case 503 where row.obj("body").str("kind") == "audio" && row.str("method") == "POST" &&
            row.str("path") == "/v1/sessions/" + row.str("resource_id") + "/events" &&
            receipt.obj("problem").str("code") == "degraded" && receipt.obj("problem").strings("degraded_features").contains("typed_input"):
            return row.adding(["speech_after":Int(Date().timeIntervalSince1970) + 30])
        case 401, 408, 424, 426, 429: return row
        case 400...499: return row.adding(["error": refusal(status, receipt.obj("problem")),"status":status])
        default: return row
        }
    }
}

func sendable(_ queue: [Record]) -> [Record] {
    var blocked = Set<String>()
    let now = Int(Date().timeIntervalSince1970)
    return Array(queue.filter { row in
        let key = row.str("resource_id")
        if row["error"] != nil { blocked.insert(key) }
        return !blocked.contains(key) && row.int("speech_after") <= now
    }.prefix(100))
}

func allowedOrigin(_ origin: String, debug: Bool) -> Bool {
    guard let url = URLComponents(string: origin), let host = url.host, !host.isEmpty,
          url.user == nil, url.password == nil, url.path.isEmpty, url.fragment == nil,
          url.query == nil, (url.port ?? 443) <= 65535 else { return false }
    return url.scheme == "https" || (debug && url.scheme == "http" && host == "127.0.0.1")
}

func sessionView(_ session: Record, _ queue: [Record]) -> Record {
    var events = session.rows("events")
    var seq = events.map { $0.int("seq") }.max() ?? 0
    for row in queue where row.str("resource_id") == session.id {
        let body = row.obj("body")
        seq += 1
        if row.str("path").hasSuffix("/events") {
            if !events.contains(where: { $0.id == body.id }) {
                events.append(body.adding(["seq": seq, "pending": true]))
            }
        } else if ["/conclusion", "/abandon"].contains(where: { row.str("path").hasSuffix($0) }) {
            events.append(["seq": seq, "kind": "pending"])
        }
    }
    return session.adding(["events": events])
}
