import Foundation

private func confirmsUpload(_ key:String,_ received:String) -> Bool {
    !key.trimmed.isEmpty && !key.hasPrefix("local://") && key == received
}

private func matchesEditSource(_ row:Record,_ source:Record) -> Bool {
    let version = source.int("version")
    return [source.id,source.str("job_id"),source.str("asset_id")].allSatisfy(validEditID) &&
        (source["session_id"] is NSNull || validEditID(source.str("session_id"))) &&
        row.str("method") == "PATCH" && row.str("path") == "/v1/fix-records/" + source.id &&
        row.str("resource_id") == source.id && (1...Int(Int32.max)).contains(version) && row.str("if_match") == "\"\(version)\""
}

// Keep the original report identity in the local journal only. A legacy
// edit can be bound once, from the exact revision its author reviewed.
func bindEditSource(_ row:Record,_ report:Record) throws -> Record {
    let source:Record = ["id":report.id,"job_id":report.str("job_id"),"asset_id":report.str("asset_id"),
                         "session_id":report["session_id"] ?? NSNull(),"version":report.int("version")]
    guard row["edit_source"] == nil, matchesEditSource(row,source) else {
        throw ServiceError("Couldn’t verify the original report. Review the saved report before retrying.")
    }
    return row.adding(["edit_source":source])
}

func editChange(_ report:Record,_ patch:Record) throws -> Record {
    let row = change(report.id,"/fix-records/" + report.id,patch,method:"PATCH",version:report.int("version"))
    return try bindEditSource(row,report)
}

extension Workspace {
    /// Bind earlier unversioned journal metadata to the exact original record.
    /// Missing connectivity leaves the change queued. A refusal or a different
    /// revision leaves it for explicit review, without sending anything.
    func preparedEdit(_ row:Record) async throws -> Record? {
        let id = row.str("resource_id"),path = "/fix-records/" + id
        guard validEditID(id),row.str("path") == "/v1" + path else { return nil }
        if row["edit_source"] != nil {
            return matchesEditSource(row,row.obj("edit_source")) ? row : nil
        }
        var report = try cached(path)
        if report.isEmpty {
            do { report = try await get(path,save:false) }
            catch let failure as ServiceError where [403,404,410].contains(failure.status) { return nil }
        }
        guard report["tenant_id"] == nil || report.str("tenant_id") == profile.obj("tenant").id else { return nil }
        return try? bindEditSource(row,report)
    }
}

private func matchesEditReceipt(_ row:Record,_ body:Record) -> Bool {
    let source = row.obj("edit_source"), version = body.int("version")
    // PATCH updates one versioned row. A retry returns that original result.
    guard matchesEditSource(row,source), version > 1, version - 1 == source.int("version"),
          body.id == source.id, body.str("job_id") == source.str("job_id"),
          body.str("asset_id") == source.str("asset_id") else { return false }
    if source["session_id"] is NSNull { return body["session_id"] == nil || body["session_id"] is NSNull }
    return body.str("session_id") == source.str("session_id")
}

private func matchesJobReceipt(_ row:Record,_ body:Record) -> Bool {
    let sent = row.obj("body"), status = body.str("status"), path = row.str("path")
    let method = row.str("method"), version = body.int("version")
    // Create replays return the current job. Versioned edits replay the
    // original result of a single UPDATE against the submitted If-Match.
    if path == "/v1/jobs" {
        return method == "POST" && ["open","in_progress","closed","cancelled"].contains(status) &&
            (sent["asset_id"] == nil || sent.str("asset_id") == body.str("asset_id"))
    }
    guard version > 1, row.str("if_match") == "\"\(version - 1)\"" else { return false }
    let target = "/v1/jobs/" + body.id
    if method == "POST" {
        return (path == target + "/cancel" && status == "cancelled") ||
            (path == target + "/reopen" && status == "in_progress")
    }
    guard method == "PATCH", path == target, ["open","in_progress"].contains(status) else { return false }
    let edits = ["asset_id","assigned_to","reported_fault"].filter { sent[$0] != nil && !(sent[$0] is NSNull) }
    return !edits.isEmpty && edits.allSatisfy { sent[$0] is String && sent.str($0) == body[$0] as? String }
}

// Go stores these observations verbatim. Check the submitted fields before
// retiring a note or the only local copy of a recording or photo.
private func matchesEventPayload(_ kind:String,_ sent:Record,_ received:Record) -> Bool {
    guard sent.int("for_card_seq") == received.int("for_card_seq") else { return false }
    switch kind {
    case "note":
        guard !sent.str("text").trimmed.isEmpty else { return false }
    case "photo","audio":
        guard confirmsUpload(sent.str("key"),received.str("key")) else { return false }
        if kind == "audio", !(1...120000).contains(sent.int("duration_ms")) { return false }
    default: return true
    }
    // The flat v1 payload contains only strings and integers. A visit photo
    // can omit its caption and a standalone observation has no card.
    guard sent.int("v") == 1, sent.keys == received.keys else { return false }
    return sent.keys.allSatisfy { name in
        if let text = sent[name] as? String { return text == received[name] as? String }
        guard let value = sent.number(name) as? Int, value >= 0 else { return false }
        return value == received.number(name) as? Int
    }
}

/// A 2xx response is only a receipt for the same resource and operation.
func validReceipt(_ row:Record,_ body:Record,user:String? = nil) -> Bool {
    let path = row.str("path").components(separatedBy:"/")
    guard (3...5).contains(path.count), path[1] == "v1" else { return false }
    let resource = path[2], sent = row.obj("body")
    let target = path.count > 3 ? path[3] : sent.id
    let action = path.count > 4 ? path[4] : ""
    guard !target.isEmpty else { return false }
    if action == "close" || resource == "fix-records" {
        let linked:String
        switch resource {
        case "sessions": linked = body.str("session_id")
        case "jobs":
            guard body["session_id"] == nil || body["session_id"] is NSNull else { return false }
            linked = body.str("job_id")
        case "fix-records":
            guard (action == "review" && row.str("method") == "POST") || matchesEditReceipt(row,body) else { return false }
            linked = body.id
        default: return false
        }
        return target == linked && !body.id.isEmpty && !body.str("job_id").isEmpty && !body.str("asset_id").isEmpty &&
            body.int("version") > 0 && !body.str("root_cause").trimmed.isEmpty &&
            (action != "close" || sent.obj("fix_record").id == body.id) &&
            (sent["expected_asset_id"] == nil || sent.str("expected_asset_id") == body.str("asset_id"))
    }
    if resource == "sessions" {
        let session = action == "abandon" ? body : body.obj("session")
        guard session.id == target, !session.str("job_id").isEmpty,
              ["active","concluded","closed","abandoned"].contains(session.str("status")) else { return false }
        let received = body.obj("event"), payload = received.obj("payload")
        if action.isEmpty { return session.str("job_id") == sent.str("job_id") }
        guard received.int("seq") >= 2, !received.id.isEmpty, received.str("actor") == "tech",
              received.int("seq") != body.obj("card").int("seq") else { return false }
        if let user, let owner = received["actor_user_id"], !(owner is NSNull), owner as? String != user { return false }
        switch action {
        case "events":
            return received.id == sent.id && received.str("kind") == sent.str("kind") &&
                matchesEventPayload(sent.str("kind"),sent.obj("payload"),payload) && (!safetyStop(sent) || safetyStop(received))
        case "conclusion":
            // Go resolves an omitted legacy target under the session lock.
            // On retry the event keeps its original target, even after a new card.
            if let user, received.str("actor_user_id") != user { return false }
            let card = payload.int("card_seq"), decision = sent.str("decision")
            return received.id == sent.str("event_id") && payload.int("v") == 1 &&
                card >= 2 && card < received.int("seq") && (sent["card_seq"] == nil || sent.int("card_seq") == card) &&
                payload.str("reason") == sent.str("reason") && ["accept","reject"].contains(decision) &&
                received.str("kind") == (decision == "accept" ? "conclusion_accepted" : "conclusion_rejected")
        case "abandon":
            return received.id == sent.str("event_id") && received.str("kind") == "abandoned" &&
                session.str("status") == "abandoned" && payload.str("reason") == sent.str("reason") && payload.str("note") == sent.str("note")
        default: return false
        }
    }
    guard body.id == target, body.int("version") > 0 else { return false }
    switch resource {
    case "jobs": return matchesJobReceipt(row,body)
    case "assets":
        return !body.str("site_id").isEmpty && !body.str("model_text").isEmpty &&
            (sent["nameplate_photo_key"] == nil || sent["nameplate_photo_key"] is NSNull ||
                confirmsUpload(sent.str("nameplate_photo_key"),body.str("nameplate_photo_key")))
    case "sites": return !body.str("name").isEmpty
    default: return false
    }
}

extension Workspace {
    private func rememberJob(_ job:Record) throws {
        let previous = try cached("/jobs/" + job.id)
        guard previous.int("version") <= job.int("version") else { return }
        var next = previous.adding(job)
        next.removeValue(forKey:"details")
        let unit = next.str("asset_id")
        if next.obj("asset").id != unit {
            next["asset"] = unit.isEmpty ? nil : try cached("/assets/" + unit)
        }
        try store("/jobs/" + job.id,next)
        for path in [dayPath,historyPath] {
            let page = try cached(path)
            var items = page.rows("items")
            let existing = items.firstIndex { $0.id == next.id }
            let mine = next.str("assigned_to") == profile.obj("user").id
            let show = mine && (path == dayPath || ["closed","cancelled"].contains(next.str("status")))
            if let existing { items.remove(at:existing) }
            if show { items.insert(next,at:existing ?? 0) }
            if show || existing != nil { try store(path,page.adding(["items":items])) }
        }
    }

    // Write through the cache first. A failed write leaves the original queue
    // item and idempotency key available for replay after a restart.
    func rememberReceipt(_ row:Record,_ body:Record) throws -> Bool {
        let path = row.str("path").components(separatedBy:"/")
        let action = path.count > 4 ? path[4] : ""
        if action == "close" || path[2] == "fix-records" {
            let target = "/fix-records/" + body.id
            let jobID = body.str("job_id"), sessionID = body.str("session_id")
            let visit = action == "close" && !sessionID.isEmpty ? try cached("/sessions/" + sessionID) : [:]
            guard visit.isEmpty || visit.str("job_id") == jobID else { return false }
            if try cached(target).int("version") <= body.int("version") { try store(target,body) }
            if !visit.isEmpty { try store("/sessions/" + sessionID,visit.adding(["status":"closed"])) }
            var job = try cached("/jobs/" + jobID)
            // Reopened jobs still name the latest historical repair.
            let latest = job.str("fix_record_id") == body.id
            let seen = latest || job.strings("fix_record_ids").contains(body.id)
            if action == "close", job.id == jobID, job.str("asset_id") == body.str("asset_id"),
               !seen || (latest && job.str("status") == "closed") {
                job["status"] = "closed"
                job["closed_at"] = body.str("confirmed_at")
                job["fix_record_id"] = body.id
                job["fix_record_ids"] = [body.id] + job.strings("fix_record_ids").filter { $0 != body.id }
                if !sessionID.isEmpty && job.obj("session").id == sessionID {
                    job["session"] = job.obj("session").adding(["status":"closed"])
                }
                try rememberJob(job)
            }
        } else if path[2] == "jobs" {
            try rememberJob(body)
        } else if path[2] == "sessions" {
            let summary = action == "abandon" ? body : body.obj("session")
            let target = "/sessions/" + summary.id
            let old = try cached(target)
            guard old.isEmpty || old.str("job_id") == summary.str("job_id") else { return false }
            let event = body.obj("event")
            var events = old.rows("events")
            if !event.id.isEmpty {
                if events.contains(where:{ ($0.id == event.id) != ($0.int("seq") == event.int("seq")) }) { return false }
                if !events.contains(where:{ $0.id == event.id }) { events.append(event) }
            }
            var next = old.adding(summary)
            next.removeValue(forKey:"event")
            next["events"] = events.sorted { $0.int("seq") < $1.int("seq") }
            if ["closed","abandoned"].contains(old.str("status")) { next["status"] = old.str("status") }
            try store(target,next)
            var job = try cached("/jobs/" + summary.str("job_id"))
            if !job.isEmpty, !["cancelled","closed"].contains(job.str("status")),
               job.obj("session").id == summary.id || (action.isEmpty && job.str("asset_id") == row.obj("body").str("expected_asset_id")) {
                job["session"] = summary
                if action.isEmpty { job["status"] = "in_progress" }
                try rememberJob(job)
            }
        } else if ["assets","sites"].contains(path[2]) {
            let target = "/" + path[2] + "/" + body.id
            let old = try cached(target)
            if old.int("version") <= body.int("version") { try store(target,old.adding(body)) }
        } else { return false }
        return true
    }
}
