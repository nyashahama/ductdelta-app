import Foundation

struct SignedDevice: Equatable, Identifiable {
    let id: String
    let name: String
    let current: Bool
    let signedIn: String
    let active: String
    var distinction = ""
}

// Avoid rendering user-controlled agent strings. Browser names embedded in
// compatibility tokens give the wrong result unless checked in this order.
private func deviceName(_ kind: String, _ agent: String) -> String {
    let ua = agent.lowercased()
    func has(_ words: String...) -> Bool { words.contains { ua.contains($0) } }
    if kind == "bearer" {
        if has("android", "okhttp") { return "Android phone" }
        if has("ipad") { return "iPad" }
        return has("iphone", "cfnetwork", "darwin") ? "iPhone" : "Phone"
    }
    let browser: String
    if has("edg/", "edga/", "edgios/") {
        browser = "Edge"
    } else if has("firefox/", "fxios/") {
        browser = "Firefox"
    } else if has("chrome/", "crios/") {
        browser = "Chrome"
    } else if has("safari/") {
        browser = "Safari"
    } else {
        return "Web browser"
    }
    for (match, name) in [
        ("android", "Android"), ("iphone", "iPhone"), ("ipad", "iPad"),
        ("windows", "Windows"), ("macintosh", "Mac"), ("mac os x", "Mac"), ("linux", "Linux"), ("x11", "Linux"),
    ] {
        if has(match) { return browser + " on " + name }
    }
    return browser
}

func deviceRows(_ response: Record) -> [SignedDevice]? {
    guard let items = response["items"] as? [Record] else { return nil }
    var ids = Set<String>()
    var rows: [(device: SignedDevice, start: Date, seen: Date)] = []
    for item in items {
        let id = item.id
        let kind = item.str("kind")
        let start = item.str("created_at")
        let seen = item.str("last_seen_at")
        guard validEditID(id), UUID(uuidString: id)?.uuidString.lowercased() == id, ids.insert(id).inserted,
            let current = item.bool("current"), kind == "bearer" || (!current && kind == "cookie"),
            let created = reportTime(start), let active = reportTime(seen)
        else { return nil }
        rows.append(
            (
                SignedDevice(
                    id: id, name: deviceName(kind, item.str("user_agent")),
                    current: current, signedIn: start, active: seen), created, active
            ))
    }
    guard rows.filter({ $0.device.current }).count == 1 else { return nil }
    // Number ties by creation and ID, never by last activity which may change on refresh.
    rows.sort { ($0.start, $0.device.id) < ($1.start, $1.device.id) }
    let ties = Dictionary(grouping: rows.indices) {
        rows[$0].device.name + "/" + String(Int(floor(rows[$0].start.timeIntervalSince1970)))
    }
    for group in ties.values where group.count > 1 {
        for (index, i) in group.enumerated() { rows[i].device.distinction = "\(index + 1) of \(group.count)" }
    }
    return rows.sorted { lhs, rhs in
        if lhs.device.current != rhs.device.current { return lhs.device.current }
        if lhs.seen != rhs.seen { return lhs.seen > rhs.seen }
        if lhs.start != rhs.start { return lhs.start > rhs.start }
        return lhs.device.id < rhs.device.id
    }.map(\.device)
}

struct DeviceReview: Equatable {
    let target: SignedDevice
    let current: String
    let scope: String
    let epoch: Int
}

extension Workspace {
    func deviceReview(_ response: Record, _ id: String) -> DeviceReview? {
        guard signedIn, !updateRequired, validSession(origin, profile), let scope = profileScope(origin, profile),
            let devices = deviceRows(response), let mine = devices.first,
            let target = devices.first(where: { !$0.current && $0.id == id })
        else { return nil }
        return DeviceReview(target: target, current: mine.id, scope: scope, epoch: epoch)
    }

    func revokeDevice(_ review: DeviceReview, _ response: Record) async throws -> Record {
        guard !offline, deviceReview(response, review.target.id) == review else {
            throw ServiceError("Refresh signed-in devices before trying again.")
        }
        // A lost reply or an already expired session can also mean success.
        // Never replay DELETE automatically. Only the live list can confirm it.
        do { _ = try await request("/auth/sessions/" + review.target.id, method: "DELETE") } catch let error
            as ServiceError where error.status == 404
        {} catch is URLError {}
        try Task.checkCancellation()
        guard epoch == review.epoch else { throw CancellationError() }
        let fresh = try await get("/auth/sessions", save: false)
        guard let rows = deviceRows(fresh), rows.first?.id == review.current,
            !rows.contains(where: { $0.id == review.target.id })
        else {
            throw ServiceError("Couldn’t confirm sign-out. Refresh signed-in devices.")
        }
        return fresh
    }
}
