import Foundation

// Only the local draft carries a save time. A repeated keypress can leave
// the displayed digits unchanged, including the precision of a partial entry.
func draftForSave(_ name: String, _ fields: Record?, _ drafts: Record, now: Date = Date()) -> Record? {
    guard var saved = fields, let route = Route(draft: name), route.page == .reading, route.draft == name,
        !route.id.trimmed.isEmpty, !route.context.trimmed.isEmpty, route.version > 0
    else { return fields }
    let reading = saved.str("reading").trimmed
    guard !reading.isEmpty else { return nil }
    let previous = drafts.obj(name)
    if reading == previous.str("reading").trimmed && saved.str("unit").trimmed == previous.str("unit").trimmed {
        saved["_saved_at"] = previous["_saved_at"]
    } else {
        saved["_saved_at"] = now.formatted(Date.ISO8601FormatStyle(includingFractionalSeconds: true))
    }
    return saved
}

// A reading and a skip both answer a single card. A note, photo or
// correction can refer to that card without submitting its meter entry.
private func meterCard(_ row: Record) -> Int? {
    let id = row.str("resource_id")
    let body = row.obj("body")
    let payload = body.obj("payload")
    guard !id.trimmed.isEmpty, row.str("method") == "POST", row.str("path") == "/v1/sessions/\(id)/events",
        ["reading", "skip"].contains(body.str("kind")), payload.int("v") == 1, payload.int("for_card_seq") > 0
    else { return nil }
    return payload.int("for_card_seq")
}

// Move the exact text and save time into the local journal row. wireMutation
// omits these fields. While queued or refused the work is counted only once.
func queueReadingDraft(_ row: Record, _ source: Route?, _ fields: Record?, _ edits: inout Record) throws -> Record {
    guard let source, [Page.visit, .reading].contains(source.page) else { return row }
    let card = meterCard(row)
    if source.page == .reading && (source.id != row.str("resource_id") || source.version != card) {
        throw ServiceError(CommonStrings.checkChanged)
    }
    guard let card, source.id == row.str("resource_id"), !source.context.trimmed.isEmpty else { return row }
    let key = Route(.reading, source.id, source.context, card).draft
    if source.page == .reading, let fields { edits[key] = draftForSave(key, fields, edits) }
    var pending = row.adding(["reading_key": key])
    if !edits.obj(key).str("reading").trimmed.isEmpty { pending["reading_draft"] = edits.removeValue(forKey: key) }
    return pending
}

// A new edit, clear or submission supersedes the old recovery copy even
// if that newer entry subsequently disappears from the drafts or cache.
func latestReadingDrafts(_ queue: [Record], editing: String = "") -> [Record] {
    var next = queue
    var newer: Set<String> = [editing]
    for index in queue.indices.reversed() {
        guard let key = queue[index]["reading_key"] as? String, !newer.insert(key).inserted else { continue }
        next[index].removeValue(forKey: "reading_draft")
    }
    return next
}

private func submittedReading(_ row: Record) -> Route? {
    let key = row.str("reading_key")
    guard let target = Route(draft: key), target.page == .reading, target.draft == key,
        !target.context.trimmed.isEmpty, target.id == row.str("resource_id"), target.version == meterCard(row)
    else { return nil }
    return target
}

// validReceipt checks the request, event and card. The recovery copy also
// binds the parent job, even after the visit cache has been cleared.
func confirmsReadingDraft(_ row: Record, _ body: Record) -> Bool {
    guard row["reading_key"] != nil else { return true }
    let event = body.obj("event")
    let received = event.obj("payload")
    let sent = row.obj("body").obj("payload")
    guard let target = submittedReading(row), target.context == body.obj("session").str("job_id"),
        event.int("seq") > target.version, received.int("v") == 1
    else { return false }
    if event.str("kind") == "skip" {
        return sent.str("reason") == received.str("reason") && sent.str("note") == received.str("note")
    }
    let original = sent.obj("quantity")
    let quantity = received.obj("quantity")
    guard let value = original.number("value") else { return false }
    return original.str("unit") == quantity.str("unit") && value == quantity.number("value")
        && sent.flag("confirmed_out_of_range") == received.flag("confirmed_out_of_range")
}

extension Workspace {
    // Discard operates on one visit. A saved answer from another phone
    // is a comparison for this draft, never a receipt for it.
    func restoringReadings(_ removed: [Record], _ proposed: Record) throws -> Record {
        guard let row = removed.first(where: { $0["reading_draft"] != nil }) else { return proposed }
        let visit = try cached("/sessions/" + row.str("resource_id"))
        let events = visit.rows("events")
        var handled = Set<Int>()
        var edits = proposed
        for change in removed.reversed() {
            guard let card = meterCard(change), handled.insert(card).inserted,
                let target = submittedReading(change), edits[target.draft] == nil,
                !change.obj("reading_draft").str("reading").trimmed.isEmpty
            else { continue }
            // A refresh can prove the write after a response was lost.
            let id = change.obj("body").id
            if let event = events.first(where: { $0.id == id && !$0.flag("pending") }) {
                let receipt: Record = ["session": visit, "event": event]
                if validReceipt(change, receipt, user: profile.obj("user").id),
                    confirmsReadingDraft(change, receipt)
                {
                    continue
                }
            }
            edits[target.draft] = change["reading_draft"]
        }
        return edits
    }
}
