import Foundation

func appStoreURL(_ id: String, bundle: String?) -> URL? {
    guard bundle == "com.ductdelta.mobile", (1...19).contains(id.utf8.count),
        id.first != "0", id.utf8.allSatisfy({ (48...57).contains($0) })
    else { return nil }
    return URL(string: "https://apps.apple.com/app/id" + id)
}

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
    let user = profile.obj("user")
    let tenant = profile.obj("tenant")
    guard !user.id.isEmpty, !tenant.id.isEmpty, user.flag("active"),
        ["lead", "admin", "tech"].contains(user.str("role"))
    else { return nil }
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
        !profile.str("token").isEmpty, let end = timestamp(profile.str("expires_at"))
    else { return false }
    return end > now
}

func change(_ resource: String, _ path: String, _ body: Record, method: String = "POST", version: Int = 0) -> Record
{
    let key = uuid7()
    var row: Record = [
        "id": key, "resource_id": resource, "path": "/v1" + path,
        "method": method, "body": body, "idempotency_key": key,
    ]
    if version > 0 { row["if_match"] = "\"\(version)\"" }
    return row
}

func event(_ session: String, _ kind: String, _ payload: Record) -> Record {
    change(
        session, "/sessions/\(session)/events",
        [
            "id": uuid7(), "kind": kind, "client_created_at": ISO8601DateFormatter().string(from: Date()),
            "payload": payload.adding(["v": 1]),
        ])
}

func refusal(_ status: Int, _ problem: Record) -> String {
    switch status {
    case 401: return CommonStrings.sessionEnded
    case 403: return CommonStrings.noAccess
    case 404: return CommonStrings.gone
    case 409, 412: return CommonStrings.changed
    case 426: return AccountStrings.update
    case 429: return CommonStrings.slowDown
    case 500...599: return CommonStrings.serviceUnavailable
    default:
        let errors = problem.rows("errors").map { $0.str("message") }.joinedNonEmpty("\n")
        if !errors.isEmpty { return errors }
        return problem.str("detail").isEmpty ? CommonStrings.checkEntries : problem.str("detail")
    }
}

// Missing or duplicate receipts have an uncertain outcome. Keep the original IDs for replay.
func reconcile(_ queue: [Record], _ results: [Record]) -> [Record] {
    let receipts = Dictionary(grouping: results, by: \.id)
    return queue.compactMap { row in
        guard let matches = receipts[row.id], matches.count == 1, let receipt = matches.first else { return row }
        let status = receipt.int("status")
        switch status {
        case 200...299: return validReceipt(row, receipt.obj("body"), status: status) ? nil : row
        case 503
        where row.obj("body").str("kind") == "audio" && row.str("method") == "POST"
            && row.str("path") == "/v1/sessions/" + row.str("resource_id") + "/events"
            && receipt.obj("problem").str("code") == "degraded"
            && receipt.obj("problem").strings("degraded_features").contains("typed_input"):
            return row.adding(["speech_after": Int(Date().timeIntervalSince1970) + 30])
        case 401, 408, 426, 429: return row
        case 424:
            var waiting = row
            waiting.removeValue(forKey: "awaiting_confirmation")
            return waiting
        case 400...499:
            let problem = receipt.obj("problem")
            var failed = row.adding(["error": refusal(status, problem), "status": status])
            failed.removeValue(forKey: "awaiting_confirmation")
            failed.removeValue(forKey: "confirmed_repair")
            failed.removeValue(forKey: "existing_unit")
            failed.removeValue(forKey: "capture_issue")
            if let capture = refusedCapture(failed, problem) { return capture }
            if problem.str("code") == "conflict", problem.int("status") == 409 {
                let current = problem.obj("current")
                failed["confirmed_repair"] = repairConflict(failed, current)?.summary
                failed["existing_unit"] = unitConflict(failed, current)
            }
            return failed
        default: return row
        }
    }
}

func sendable(_ queue: [Record]) -> [Record] {
    var blocked = Set<String>()
    var cancelRefusals = Set<String>()
    var refusedReports = [String: [RepairConflict]]()
    let now = Int(Date().timeIntervalSince1970)
    let ready = queue.filter { row in
        let key = row.str("resource_id")
        if let old = repairConflict(row) {
            refusedReports[key, default: []].append(old)
            return false
        }
        if refusedReports[key]?.allSatisfy({ $0.permits(row) }) == false { blocked.insert(key) }
        if separateCancellation(row, key) {
            cancelRefusals.insert(key)
            return false
        }
        if row["error"] != nil || (cancelRefusals.contains(key) && row.str("path").hasSuffix("/cancel")) {
            blocked.insert(key)
        }
        return !blocked.contains(key) && row.int("speech_after") <= now
    }
    // Keep a setup or one card's observations in a single request when they fit.
    // Scan groups in reverse start order because moving a cut can split another group.
    let limit = 25
    guard ready.count > limit else { return ready }
    var spans: [String: (first: Int, last: Int)] = [:]
    for (index, row) in ready.enumerated() {
        let resource = row.str("resource_id")
        let path = row.str("path")
        let card = row.obj("body").obj("payload").int("for_card_seq")
        let group: String
        if card > 0, row.str("method") == "POST", path == "/v1/sessions/" + resource + "/events" {
            group = "card:\(resource):\(card)"
        } else if ["/v1/sites", "/v1/assets", "/v1/jobs"].contains(where: { path == $0 || path.hasPrefix($0 + "/") }
        ) {
            group = "job:" + resource
        } else {
            continue
        }
        spans[group] = (spans[group]?.first ?? index, index)
    }
    var cut = limit
    for span in spans.values.sorted(by: { $0.first > $1.first })
    where
        span.first < cut && span.last >= cut && span.last - span.first < limit
    {
        cut = span.first
    }
    return Array(ready.prefix(cut > 0 ? cut : limit))
}

// The same canonical origin scopes both bearer credentials and pending work.
func canonicalOrigin(_ raw: String, debug: Bool) -> String? {
    let input = raw.lowercased()
    guard input.range(of: "^https?://[a-z0-9.-]+(:[0-9]{1,5})?/?$", options: .regularExpression) != nil,
        !input.contains(where: { $0.isWhitespace }),
        let url = URLComponents(string: input), let host = url.host, let scheme = url.scheme,
        (1...65535).contains(url.port ?? 443)
    else { return nil }
    let local = debug && host == "127.0.0.1"
    if !local
        && (scheme != "https" || host == "localhost" || host.hasSuffix(".localhost") || host.hasPrefix("127.")
            || host == "0.0.0.0" || host.allSatisfy(\.isNumber))
    {
        return nil
    }
    let labels = host.components(separatedBy: ".")
    guard host.count <= 253,
        labels.allSatisfy({ (1...63).contains($0.count) && !$0.hasPrefix("-") && !$0.hasSuffix("-") })
    else { return nil }
    let base = scheme + "://" + host
    guard let port = url.port, port != (scheme == "https" ? 443 : 80) else { return base }
    return base + ":" + String(port)
}

func allowedOrigin(_ origin: String, debug: Bool) -> Bool { canonicalOrigin(origin, debug: debug) == origin }

// Zero marks a broken sequence. A damaged high-water mark cannot prevent
// the technician from reading pending work and safety warnings.
func localSequence(after previous: Int) -> Int {
    previous == Int.max ? 0 : previous + 1
}

func sessionView(_ session: Record, _ queue: [Record]) -> Record {
    let changes = queue.filter { $0.str("resource_id") == session.id }
    // A broken row invalidates the sequence. Preserve safety stops on either
    // side of it when displaying local changes over the saved log.
    let saved = session["events"] as? [Record]
    if changes.isEmpty, saved != nil || session["events"] == nil { return session }
    var events = saved ?? (session["events"] as? [Any] ?? []).map { $0 as? Record ?? [:] }
    var seq = events.lazy.map { $0.int("seq") }.max() ?? 0
    for row in changes {
        let body = row.obj("body")
        seq = localSequence(after: seq)
        if row.str("path").hasSuffix("/events") {
            if !events.contains(where: { $0.id == body.id }) {
                events.append(body.adding(["seq": seq, "pending": true]))
            }
        } else if ["/conclusion", "/abandon"].contains(where: { row.str("path").hasSuffix($0) }) {
            let decision = body.str("event_id")
            if !decision.isEmpty, events.contains(where: { $0.id == decision }) { continue }
            if row.str("path") == "/v1/sessions/" + session.id + "/conclusion", row.str("method") == "POST",
                row["error"] == nil, !decision.isEmpty, body.int("card_seq") > 0,
                ["accept", "reject"].contains(body.str("decision"))
            {
                let rejected = body.str("decision") == "reject"
                var payload: Record = ["card_seq": body.int("card_seq"), "v": 1]
                if rejected { payload["reason"] = body.str("reason") }
                events.append([
                    "id": decision, "seq": seq, "kind": rejected ? "conclusion_rejected" : "conclusion_accepted",
                    "pending": true, "payload": payload,
                ])
            } else {
                events.append(["seq": seq, "kind": "pending"])
            }
        }
    }
    return session.adding(["events": events])
}
