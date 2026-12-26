import Foundation

/// Query text is transient. Persist list membership and normalized records,
/// never an API address containing a technician's search.
struct ReadFilter {
    let path: String
    let term: String
    let team: Bool
    let view: String
    let cursor: String
    let count: Int

    init(_ request: String) {
        let parts = URLComponents(string: request)
        let params = parts?.queryItems ?? []
        func param(_ key: String) -> String { params.first { $0.name == key }?.value ?? "" }
        path = parts?.path ?? request
        term = param("q").trimmed
        team = param("assigned") == "anyone"
        view = param("view")
        cursor = param("cursor")
        count = max(1, min(50, Int(param("limit")) ?? 50))
    }
    var directory: Bool { ["/assets", "/sites", "/jobs"].contains(path) }
    var key: String { directory ? path + "/" + (team ? "team" : "mine") + "/" + view : path }
    var savedCursor: Bool { cursor.hasPrefix("saved-") }
    var pageKey: String { key + "|" + cursor }
    var offset: Int { savedCursor ? max(0, Int(cursor.dropFirst(6)) ?? 0) : 0 }

    func allows(_ job: Record, _ user: String) -> Bool {
        (team || job.str("assigned_to").isEmpty || job.str("assigned_to") == user)
            && (view != "history" || ["closed", "cancelled"].contains(job.str("status")))
    }
}

func matchesFieldRecord(_ row: Record, _ term: String) -> Bool {
    if term.isEmpty { return true }
    let unit = row.obj("asset").isEmpty ? row : row.obj("asset")
    let model = [unit.str("manufacturer_text"), unit.str("model_text")].joinedNonEmpty(" ")
    let fields =
        ["external_ref", "reported_fault", "name", "address"].map(row.str)
        + ["site_name", "site_address", "serial"].map(unit.str) + [model, row.obj("assignee").str("name")]
    return fields.contains { $0.localizedCaseInsensitiveContains(term) }
}

/// Never relabel one work order using contradictory metadata from a sibling
/// on the same page. The server may return different revisions of a site.
struct PageLocations {
    private var labels: [String: [String]] = [:]
    mutating func check(_ unit: Record) throws {
        if unit.id.isEmpty { return }
        let key = "unit/" + unit.id + "/" + String(unit.int("version"))
        try compare(key, ["site_id", "manufacturer_text", "model_text", "serial"].map(unit.str))
        if !unit.str("site_id").isEmpty && !unit.str("site_name").isEmpty {
            try compare(
                "site/" + unit.str("site_id") + "/" + String(unit.int("site_version")),
                ["site_name", "site_address"].map(unit.str))
        }
    }
    private mutating func compare(_ key: String, _ value: [String]) throws {
        if let previous = labels[key], previous != value {
            throw ServiceError("Site or equipment details conflict. Refresh before choosing a job.")
        }
        labels[key] = value
    }
}

func checkedJob(_ value: Record) throws -> Record {
    let details = value.obj("details")
    var job = value.adding(details)
    job.removeValue(forKey: "details")
    let unit = job.obj("asset")
    let assigned = job.obj("assignee")
    let session = job.obj("session")
    let history = job.rows("ended_diagnoses")
    guard !job.id.isEmpty, job.id == value.id, job.int("version") > 0,
        assigned.isEmpty || assigned.id == job.str("assigned_to"),
        unit.isEmpty || unit.id == job.str("asset_id"),
        details.isEmpty || unit.id == job.str("asset_id"),
        session.isEmpty || session.str("job_id") == job.id,
        Set(history.map(\.id)).count == history.count,
        history.allSatisfy({
            !$0.id.isEmpty && $0.str("job_id") == job.id
                && ($0.id != session.id || session.str("status") == "abandoned")
        })
    else { throw ServiceError("Work order details do not match. Refresh to check access.") }
    return job
}

/// A refresh can omit a local safety hold. Carry facts only to a matching
/// visit still linked by this job. An omitted visit leaves just the warning.
func preserveDiagnosisHistory(_ job: inout Record, _ previous: Record) {
    guard previous.id == job.id, previous.str("tenant_id") == job.str("tenant_id") else { return }
    var known = [String: Record]()
    for log in previous.rows("ended_diagnoses") where !log.id.isEmpty && log.str("job_id") == job.id {
        known[log.id] = log
    }
    if previous.flag("_safety_reported") || known.values.contains(where: { $0.flag("safety_reported") }) {
        job["_safety_reported"] = true
    }
    var logs = job.rows("ended_diagnoses")
    for i in logs.indices {
        guard let prior = known[logs[i].id] else { continue }
        if prior.flag("safety_reported") { logs[i]["safety_reported"] = true }
        for key in ["reason", "ended_at"] where logs[i].str(key).isEmpty && !prior.str(key).isEmpty {
            logs[i][key] = prior[key]
        }
    }
    let old = previous.obj("session")
    var session = keepingSteps(job.obj("session"), old)
    if !session.id.isEmpty {
        if old.id == session.id, old.str("job_id") == job.id {
            if ["closed", "abandoned"].contains(old.str("status")) { session["status"] = old["status"] }
            if !old.str("created_at").isEmpty { session["created_at"] = old["created_at"] }
        }
        if let ended = known[session.id] {
            session["status"] = "abandoned"
            if !logs.contains(where: { $0.id == session.id }) { logs.insert(ended, at: 0) }
        }
        job["session"] = session
    }
    if !logs.isEmpty { job["ended_diagnoses"] = logs }
}

/// Keep server order without allowing a delayed GET to erase a receipt.
func mergeVisit(_ old: Record, _ response: Record) throws -> Record {
    if old.isEmpty { return response }
    guard !old.id.isEmpty, old.id == response.id, !old.str("job_id").isEmpty,
        old.str("job_id") == response.str("job_id")
    else { throw ServiceError("Check the visit and try again.") }
    let cached = old.rows("events")
    let incoming = response.rows("events")
    var events = [Int: Record]()
    for event in cached + incoming {
        let seq = event.int("seq")
        guard seq > 0, events[seq] == nil || events[seq]?.id == event.id else {
            throw ServiceError("Visit events changed. Refresh before continuing.")
        }
        events[seq] = event
    }
    var next = keepingSteps(response, old)
    let original = old.obj("equipment_at_start")
    let detail = response.obj("equipment_at_start")
    if !original.id.isEmpty {
        next["equipment_at_start"] = original.id == detail.id ? detail.adding(original) : original
    }
    if !old.str("created_at").isEmpty { next["created_at"] = old["created_at"] }
    next["events"] = events.keys.sorted().compactMap { events[$0] }
    // A receipt may know a step before the log arrives. Within the same
    // step a rejection, correction or alternative advances only the sequence.
    let prior = old.str("status")
    let ended = ["closed", "abandoned"]
    let cachedSteps = old.int("step_count")
    let incomingSteps = response.int("step_count")
    let compareSteps = old["step_count"] != nil && response["step_count"] != nil && cachedSteps != incomingSteps
    let cachedSeq = cached.lazy.map { $0.int("seq") }.max() ?? 0
    let incomingSeq = incoming.lazy.map { $0.int("seq") }.max() ?? 0
    let ahead = compareSteps ? cachedSteps > incomingSteps : cachedSeq > incomingSeq
    if ended.contains(prior) || !ended.contains(response.str("status")) && ahead {
        next["status"] = prior
    }
    return next
}

struct FieldDirectory {
    var items: [String: Record]
    var lists: [String: Record]
    var parents: [String: String]
    var blocked: Set<String>
    var recent: [String]
    init(_ data: Record = [:]) {
        items = data["items"] as? [String: Record] ?? [:]
        lists = data["lists"] as? [String: Record] ?? [:]
        parents = data["parents"] as? [String: String] ?? [:]
        blocked = Set(data.strings("blocked"))
        recent = data.strings("recent")
    }
    var snapshot: Record {
        ["items": items, "lists": lists, "parents": parents, "blocked": Array(blocked), "recent": recent]
    }

    mutating func remember(_ path: String, _ row: Record) {
        if let previous = items[path], previous.int("version") > row.int("version") { return }
        items[path] = row
        if !path.hasPrefix("/jobs/") {
            recent.removeAll { $0 == path }
            recent.insert(path, at: 0)
        }
    }

    mutating func rememberUnit(_ unit: Record) {
        if unit.id.isEmpty || blocked.contains("/assets/" + unit.id) { return }
        let key = "/assets/" + unit.id
        let site = unit.str("site_id")
        if !site.isEmpty, !unit.str("site_name").isEmpty {
            remember(
                "/sites/" + site,
                [
                    "id": site, "version": unit.int("site_version"), "name": unit.str("site_name"),
                    "address": unit.str("site_address"),
                ])
        }
        var next = unit
        if unit["history"] == nil { next["history"] = items[key]?["history"] }
        remember(key, next)
    }

    mutating func trimDirectory() {
        let units = Set(items.compactMap { key, item in key.hasPrefix("/jobs/") ? item.str("asset_id") : nil })
        var sites = Set<String>()
        for prefix in ["/assets/", "/sites/"] {
            var count = 0
            for key in recent where key.hasPrefix(prefix) {
                guard let row = items[key] else { continue }
                if unitOrSiteLinked(row, prefix, units, sites) { continue }
                count += 1
                if count > 200 { items.removeValue(forKey: key) }
            }
            if prefix == "/assets/" {
                sites = Set(items.compactMap { key, item in key.hasPrefix(prefix) ? item.str("site_id") : nil })
            }
        }
        recent = recent.filter { items[$0] != nil }
    }
    private func unitOrSiteLinked(_ row: Record, _ prefix: String, _ units: Set<String>, _ sites: Set<String>)
        -> Bool
    {
        prefix == "/assets/" ? units.contains(row.id) || row["history"] != nil : sites.contains(row.id)
    }

    func current(_ key: String) -> Record {
        guard !blocked.contains(key), var row = items[key] else { return [:] }
        if key.hasPrefix("/jobs/") {
            let id = row.str("asset_id")
            var asset = current("/assets/" + id)
            asset.removeValue(forKey: "history")
            if !asset.isEmpty { row["asset"] = asset }
            if blocked.contains("/assets/" + id) { row.removeValue(forKey: "asset") }
            if blocked.contains("/sessions/" + row.obj("session").id) { row.removeValue(forKey: "session") }
            if row["ended_diagnoses"] != nil {
                let logs = row.rows("ended_diagnoses")
                if logs.contains(where: { $0.flag("safety_reported") }) { row["_safety_reported"] = true }
                row["ended_diagnoses"] = logs.filter { !blocked.contains("/sessions/" + $0.id) }
            }
            if blocked.contains("/fix-records/" + row.str("fix_record_id")) {
                row.removeValue(forKey: "fix_record_id")
            }
            if row["fix_record_ids"] != nil {
                row["fix_record_ids"] = row.strings("fix_record_ids").filter {
                    !blocked.contains("/fix-records/" + $0)
                }
            }
        } else if key.hasPrefix("/assets/") {
            if let site = items["/sites/" + row.str("site_id")], site.int("version") >= row.int("site_version") {
                row["site_name"] = site.str("name")
                row["site_address"] = site.str("address")
                row["site_version"] = site.int("version")
            }
            if row["history"] != nil {
                row["history"] = row.rows("history").filter { !blocked.contains("/jobs/" + $0.str("job_id")) }.map {
                    history -> Record in
                    var entry = history
                    if blocked.contains("/fix-records/" + entry.str("fix_record_id")) {
                        entry.removeValue(forKey: "fix_record_id")
                    }
                    if blocked.contains("/sessions/" + entry.str("session_id")) {
                        entry.removeValue(forKey: "session_id")
                    }
                    return entry
                }
            }
        }
        return row
    }

    func results(_ filter: ReadFilter, _ user: String) -> Record {
        if blocked.contains(filter.key) { return [:] }
        let isJobs = filter.path == "/jobs"
        let prefix = filter.path + "/"
        if isJobs, filter.term.isEmpty, filter.view == "day", let list = lists[filter.pageKey] {
            let rows = list.strings("ids").map { current(prefix + $0) }.filter {
                !$0.isEmpty && filter.allows($0, user)
            }
            return list.adding(["items": rows])
        }
        let all = items.keys.filter { $0.hasPrefix(prefix) }.map(current).filter {
            !$0.isEmpty && (!isJobs || filter.allows($0, user)) && matchesFieldRecord($0, filter.term)
        }
        let ordered: [Record]
        if isJobs {
            let precise = Date.ISO8601FormatStyle(includingFractionalSeconds: true)
            let whole = Date.ISO8601FormatStyle()
            ordered = all.map { row -> (Date, Record) in
                let stamp =
                    filter.view == "history"
                    ? row.str("closed_at").fallback(row.str("opened_at")) : row.str("opened_at")
                let time = (try? precise.parse(stamp)) ?? (try? whole.parse(stamp)) ?? .distantPast
                return (time, row)
            }.sorted { ($0.0, $0.1.id) > ($1.0, $1.1.id) }.map { $0.1 }
        } else {
            ordered = all.sorted { ($0.str("name"), $0.equipment, $0.id) < ($1.str("name"), $1.equipment, $1.id) }
        }
        let start = min(filter.offset, ordered.count)
        let end = min(start + filter.count, ordered.count)
        return [
            "items": Array(ordered[start..<end]), "next_cursor": end < ordered.count ? "saved-" + String(end) : "",
            "saved": true,
        ]
    }
}
