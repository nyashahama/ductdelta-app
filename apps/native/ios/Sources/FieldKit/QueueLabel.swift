import Foundation

struct QueueLabel: Hashable {
    let title, assignment, saved: String
    var summary: String { [title, assignment, saved].joinedNonEmpty("\n") }
}

func changeTitle(_ row: Record) -> String {
    let id = row.str("resource_id")
    let body = row.obj("body")
    let payload = body.obj("payload")
    switch row.str("path") {
    case "/v1/jobs": return Page.new.title
    case "/v1/assets": return SyncStrings.newUnit
    case "/v1/fix-records/" + id: return SyncStrings.edits
    case "/v1/jobs/" + id + "/close", "/v1/sessions/" + id + "/close":
        return row["error"] == nil ? Page.repair.title : SyncStrings.repairReport
    case "/v1/sites": return NewJobStrings.newSite
    case "/v1/jobs/" + id + "/cancel": return JobStrings.cancel
    case "/v1/jobs/" + id: return body["asset_id"] != nil ? SyncStrings.selectUnit : SyncStrings.jobChange
    case "/v1/sessions/" + id + "/abandon": return VisitStrings.end
    case "/v1/sessions/" + id + "/conclusion":
        switch body.str("decision") {
        case "accept": return VisitStrings.accept
        case "reject": return VisitStrings.requestAnother
        default: return SyncStrings.decision
        }
    default:
        let kind = body.str("kind")
        switch kind {
        case "audio": return voiceTitle(payload)
        case "photo": return payload.int("for_card_seq") > 0 ? MediaStrings.step : MediaStrings.visit
        case "reading", "answer", "skip", "correction", "feedback", "note": return VisitStrings.entryTitle(kind)
        default: return SyncStrings.change
        }
    }
}

// Keep private details out of the change label, which is also read aloud
// in discard prompts. Step reasons are codes. A technician's explanation
// for rejecting a cause is always free text, even when it resembles a code.
func queuedReason(_ row: Record, _ reason: String) -> String {
    let body = row.obj("body")
    if row.str("path") == "/v1/sessions/" + row.str("resource_id") + "/events",
        ["skip", "feedback"].contains(body.str("kind"))
    {
        return VisitStrings.reason(body.obj("payload").str("reason"))
    }
    return EndRequest(row)?.reason ?? reason
}

func queuedDetails(_ row: Record, _ specs: [String: UnitSpec]) -> String {
    let body = row.obj("body")
    if row.str("path") == "/v1/sessions/" + row.str("resource_id") + "/events" {
        let entry = VisitLogEntry(body, specs: specs)
        return [entry.text, entry.note].joinedNonEmpty("\n")
    }
    let contents = body.adding(body.obj("fix_record"))
    return [
        "name", "manufacturer_text", "model_text", "reported_fault", "text", "reason", "choice",
        "symptom", "root_cause", "action", "notes",
    ].map { contents.str($0) }.joinedNonEmpty("\n")
}

extension FieldDirectory {
    // Match before checking ownership. Two assignments claiming the same
    // visit are ambiguous even if only one of them is still assigned to me.
    func queueAssignments(_ ids: Set<String>, _ profile: Record) -> [String: String] {
        let candidates = items.filter { $0.key.hasPrefix("/jobs/") && ids.contains($0.value.obj("session").id) }
        let grouped = Dictionary(grouping: candidates) { $0.value.obj("session").id }
        var result = [String: String]()
        let owner = profile.obj("user").id
        let tenant = profile.obj("tenant").id
        for (id, group) in grouped {
            guard group.count == 1, let key = group.first?.key,
                let job = try? checkedJob(current(key)), key == "/jobs/" + job.id,
                job.str("assigned_to") == owner, job.str("status") == "in_progress", !job.flag("refused"),
                job.obj("session").id == id, ["active", "concluded"].contains(job.obj("session").str("status"))
            else { continue }
            let unit = job.obj("asset")
            let original = job.obj("session").obj("equipment_at_start")
            guard validEditID(unit.id), unit.id == job.str("asset_id"), original.isEmpty || original.id == unit.id,
                !unit.flag("refused"), !job.obj("session").flag("refused"),
                [job, unit, job.obj("session")].allSatisfy({
                    $0["tenant_id"] == nil || $0.str("tenant_id") == tenant
                })
            else { continue }
            let serial = singleLine(unit.str("serial"))
            result[id] = [singleLine(unit.str("site_name")), serial.isEmpty ? "" : UnitStrings.shortSerial(serial)]
                .joinedNonEmpty().fallback(singleLine(job.str("external_ref")))
        }
        return result
    }
}

private func saveTime(_ row: Record) -> Date? {
    let text = row.str("queued_at").fallback(row.obj("body").str("client_created_at"))
    if !text.isEmpty { return timestamp(text) }
    // Native requests use UUIDv7. Its leading 48 bits record creation time
    // even for actions without a client_created_at field.
    guard let uuid = UUID(uuidString: row.id)?.uuid, uuid.6 >> 4 == 7, uuid.8 >> 6 == 2 else { return nil }
    let ms = [uuid.0, uuid.1, uuid.2, uuid.3, uuid.4, uuid.5].reduce(UInt64(0)) { ($0 << 8) | UInt64($1) }
    return Date(timeIntervalSince1970: Double(ms) / 1000)
}

private func saveClock(_ zone: TimeZone) -> DateFormatter {
    let clock = DateFormatter()
    clock.locale = Locale(identifier: "en_US_POSIX")
    clock.timeZone = zone
    clock.dateFormat = "d MMM yyyy · HH:mm:ss z"
    return clock
}

struct UpdateWork: Equatable {
    let pending: Int
    let drafts: Int
    let latest: Date?

    var description: String {
        if pending == 0 && drafts == 0 { return SyncStrings.empty }
        let changes = SyncStrings.changes(pending)
        let edits = SyncStrings.savedDrafts(drafts)
        return SyncStrings.summary(changes, edits)
    }

    func savedAt(_ zone: TimeZone) -> String {
        latest.map { saveClock(zone).string(from: $0) } ?? ""
    }
}

// Never present an in-memory count as proof of what survived on disk.
func verifiedUpdateWork(_ state: Record, _ queue: [Record], _ drafts: Record) -> UpdateWork? {
    if state.isEmpty && queue.isEmpty && drafts.isEmpty { return UpdateWork(pending: 0, drafts: 0, latest: nil) }
    guard let rows = state["queue"] as? [Record], let edits = state["drafts"] as? [String: Record],
        rows.map(\.id) == queue.map(\.id), Set(edits.keys) == Set(drafts.keys)
    else { return nil }
    let times = rows.compactMap(saveTime) + edits.values.compactMap { timestamp($0.str("_saved_at")) }
    return UpdateWork(pending: rows.count, drafts: edits.count, latest: times.max())
}

extension Workspace {
    func queueLabels(_ zone: TimeZone) -> [String: QueueLabel] {
        let matches = queuedAssignments()
        let clock = saveClock(zone)
        let rows = queue.map { row -> (String, QueueLabel, String) in
            let id = row.str("resource_id")
            let path = row.str("path")
            var place = ""
            if path.hasPrefix("/v1/sessions/" + id + "/") && ![403, 404, 410].contains(row.int("status")) {
                place = matches[id] ?? ""
            } else if path == "/v1/jobs" && row.obj("body").id == id {
                place = singleLine(row.obj("site_preview").str("name"))
            }
            let stamp = saveTime(row).map { CommonStrings.savedAt(clock.string(from: $0)) } ?? ""
            let status = row["error"] != nil ? "attention" : row.flag("awaiting_confirmation") ? "sent" : "waiting"
            return (row.id, QueueLabel(title: changeTitle(row), assignment: place, saved: stamp), status)
        }
        var labels = [String: QueueLabel]()
        // Use the journal's order before the UI moves a selected item first.
        for ties in Dictionary(grouping: rows, by: { [$0.1.summary, $0.2] }).values {
            for (index, entry) in ties.enumerated() {
                let (id, line, _) = entry
                let position = ties.count > 1 ? CommonStrings.position(index + 1, ties.count) : ""
                labels[id] = QueueLabel(
                    title: line.title, assignment: line.assignment, saved: [line.saved, position].joinedNonEmpty())
            }
        }
        return labels
    }
}
