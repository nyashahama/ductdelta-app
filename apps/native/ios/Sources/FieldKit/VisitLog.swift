import Foundation

func visitRecordLabel(_ status: String, evidence: Bool = false) -> String {
    if evidence { return VisitStrings.evidence }
    let label: String
    switch status {
    case "active": label = VisitStrings.active
    case "abandoned": label = VisitStrings.ended
    case "concluded": label = VisitStrings.concluded
    case "closed": label = VisitStrings.closed
    default: return VisitStrings.readOnly
    }
    return VisitStrings.readOnlyTitle(label)
}

// Only display the fields belonging to this kind of visit event. A rejected
// conclusion has free text, while skip and feedback reasons are API codes.
struct VisitLogEntry {
    let title, text, note: String

    init(_ row: Record, specs: [String: UnitSpec]) {
        let kind = row.str("kind")
        let payload = row.obj("payload")
        switch kind {
        case "audio": title = voiceTitle(payload)
        case "conclusion_accepted" where row.flag("pending"): title = VisitStrings.accept
        case "conclusion_rejected" where row.flag("pending"): title = VisitStrings.requestAnother
        default: title = VisitStrings.entryTitle(kind)
        }
        note = ["skip", "feedback", "abandoned"].contains(kind) ? payload.str("note") : ""
        switch kind {
        case "symptom", "note": text = payload.str("text")
        case "photo": text = payload.str("caption")
        case "skip", "feedback": text = VisitStrings.reason(payload.str("reason"))
        case "conclusion_rejected": text = payload.str("reason")
        case "abandoned":
            let reason = payload.str("reason")
            text = reason == "idle_timeout" ? VisitStrings.expired : endReason(reason)
        case "answer", "reading", "correction":
            let result = kind == "correction" ? payload.obj("replacement") : payload
            let quantity = result.obj("quantity")
            let unit = quantity.str("unit")
            let value = quantity.decimalText("value")
            let reading = value.isEmpty ? "" : [value, specs[unit]?.label ?? unit].joinedNonEmpty(" ")
            text = [result.str("text"), result.str("choice"), reading].joinedNonEmpty()
        default: text = ""
        }
    }
}

/// Only limit rendering. Safety checks and photo galleries still use the full visit.
struct VisitLog {
    static let batchSize = 12
    private(set) var indices = [Int]()
    private(set) var remaining = 0
    private(set) var transcripts = [Int: String]()

    init(_ events: [Record], limit: Int = batchSize) {
        for index in events.indices.reversed() {
            let row = events[index]
            if ["local_safety_stop", "pending"].contains(row.str("kind")) { continue }
            if row.str("kind") == "transcript" {
                // Keep the first transcript for a recording, even after a late duplicate.
                let payload = row.obj("payload")
                transcripts[payload.int("audio_seq")] = payload.str("text")
            } else if indices.count < limit {
                indices.append(index)
            } else if remaining == 0, let last = indices.last, paired(row, events[last]) {
                indices.append(index)
            } else {
                remaining += 1
            }
        }
    }

    // Don't put a page break between a check, its answer and its correction.
    private func paired(_ earlier: Record, _ later: Record) -> Bool {
        let seq = earlier.int("seq")
        guard seq > 0 else { return false }
        switch earlier.str("kind") {
        case "step_card":
            let decision = ["conclusion_accepted", "conclusion_rejected"].contains(later.str("kind"))
            return later.obj("payload").int(decision ? "card_seq" : "for_card_seq") == seq
        case "answer", "reading":
            return later.str("kind") == "correction" && later.obj("payload").int("corrects_seq") == seq
        default: return false
        }
    }
}

func visitSymptomPreview(_ text: String) -> String {
    let compact = text.split(whereSeparator: \.isWhitespace).joined(separator: " ")
    guard compact.unicodeScalars.count > 96 else { return compact }
    return String(compact.unicodeScalars.prefix(95)).trimmingCharacters(in: .whitespaces) + "…"
}

/// Historical logs keep the original snapshot even if the job has since moved.
struct LogEquipment {
    let label: String
    let changed: Bool

    init(_ visit: Record, _ job: Record, _ user: String) {
        let original = visit.obj("equipment_at_start")
        let asset = job.obj("asset")
        changed =
            !original.id.isEmpty && !job.id.isEmpty && job.id == visit.str("job_id")
            && job.str("asset_id") != original.id
        if !original.equipment.isEmpty {
            label = VisitStrings.originalUnit(original.equipment)
        } else if visit.str("status") == "active", job.obj("session").str("status") == "active",
            visitWritable(job, visit, user, []), !asset.id.isEmpty, asset.id == job.str("asset_id"),
            !asset.equipment.isEmpty
        {
            label = VisitStrings.currentUnit(asset.equipment)
        } else {
            label = VisitStrings.missingOriginal
        }
    }
}
