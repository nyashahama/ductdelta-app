import Foundation

private let changedNote = ServiceError("The draft or its visit changed. Review the earlier copy in Saved drafts.")
private enum NoteKind { case job, session, reading, site }

/// Bind confirmation to the archive as displayed, including its original JSON.
struct NoteRecovery {
    fileprivate let key: String, account: String, name: String, raw: String, id: String
    fileprivate let epoch: Int
    fileprivate let kind: NoteKind
    fileprivate let data: Record
    fileprivate let fields: [String: String]

    @MainActor fileprivate func matches(_ work: Workspace) -> Bool {
        guard work.epoch == epoch, !work.updateRequired, validSession(work.origin, work.profile),
            profileScope(work.origin, work.profile) == account
        else { return false }
        let current = work.drafts.obj(key)
        return current.str("name") == name && current.str("original").utf8.elementsEqual(raw.utf8)
    }
}

extension Dictionary where Key == String, Value == Any {
    fileprivate func nullableString(_ key: String) -> Bool { self[key] is NSNull || self[key] is String }
    fileprivate func unsigned(_ key: String) -> Bool {
        guard let n = number(key) as? Int else { return false }
        return n >= 0
    }
    fileprivate var previousRepairs: Int? {
        guard self["fix_record_id"] == nil || nullableString("fix_record_id") else { return nil }
        let latest = str("fix_record_id")
        if self["fix_record_ids"] == nil { return latest.isEmpty ? 0 : 1 }
        guard let ids = self["fix_record_ids"] as? [String], Set(ids).count == ids.count,
            ids.allSatisfy({ UUID(uuidString: $0) != nil }), latest.isEmpty || ids.first == latest
        else { return nil }
        return ids.count
    }
}

// Expo stored text, including unfinished numbers, separately from confirmation.
// Map only editor fields. Row keys, upload references and decisions never cross over.
private func archivedRepair(_ data: Record, _ kind: String, _ id: String) -> [String: String]? {
    let form = data.obj("form")
    guard data["kind"] == nil || data.str("kind") == kind, data["id"] == nil || data.id == id,
        UUID(uuidString: data.str("assetId")) != nil, data["fixCount"] == nil || data.unsigned("fixCount"),
        data["proposal"] is NSNull || (kind == "session" && data.int("proposal") > 0 && form.flag("workReviewed")),
        data["technicianStopped"] == nil || data.bool("technicianStopped") != nil,
        data.nullableString("evidence"),
        data["after"] is NSNull || data.number("after")?.doubleValue.isFinite == true,
        kind == "session" || data["evidence"] is NSNull && data["after"] is NSNull,
        ["symptom", "root_cause", "action", "notes"].allSatisfy({ form[$0] is String }),
        ["verification", "otherVerification", "pendingCode"].allSatisfy({ form[$0] == nil || form[$0] is String }),
        ["service_result", "verificationFor"].allSatisfy({
            form[$0] == nil || ["restored", "unverified"].contains(form.str($0))
        }),
        form["workReviewed"] == nil || form.bool("workReviewed") != nil, form.nullableString("unitRefrigerant"),
        let parts = form["parts"] as? [Record], parts.count <= 30,
        let gases = form["refrigerant"] as? [Record], gases.count <= 5,
        let codes = form["fault_codes"] as? [String], codes.count <= 20
    else { return nil }
    guard !codes.contains(where: { $0.contains(",") }) else { return nil }
    var fields = [
        "symptom": form.str("symptom"), "root_cause": form.str("root_cause"), "action": form.str("action"),
        "notes": form.str("notes"), "parts": String(parts.count), "gas": String(gases.count),
        "codes": codes.joined(separator: ", "),
        "pendingCode": form.str("pendingCode"),
    ]
    for (i, p) in parts.enumerated() {
        guard ["part_number", "description", "quantity"].allSatisfy({ p[$0] is String }) else { return nil }
        fields["part\(i)"] = p.str("part_number")
        fields["desc\(i)"] = p.str("description")
        fields["qty\(i)"] = p.str("quantity")
    }
    for (i, g) in gases.enumerated() {
        guard ["refrigerant", "charged", "recovered"].allSatisfy({ g[$0] is String }) else { return nil }
        fields["type\(i)"] = g.str("refrigerant")
        fields["charged\(i)"] = g.str("charged")
        fields["recovered\(i)"] = g.str("recovered")
    }
    let selection = form.str("service_result")
    let bound = form.str("verificationFor").fallback(selection)
    if !bound.isEmpty {
        guard selection.isEmpty || selection == bound else { return nil }
        fields[bound] = form.str("verification")
        fields[bound == "restored" ? "unverified" : "restored"] = form.str("otherVerification")
    }
    return fields
}

// Linking another unit changes the editor's equipment context. Only copy a
// recognized manual draft for this exact job and locally entered unit.
extension NoteRecovery {
    func selectedSite(_ site: String) -> Record? {
        guard kind == .site, data.str("kind") == "existing", data.id == site else { return nil }
        return data
    }

    func firstManualCopy(_ job: String, _ unit: String) -> [String: String]? {
        let form = data.obj("form")
        guard kind == .job, id == job, data.str("assetId") == unit, data.int("fixCount") == 0,
            !data.flag("technicianStopped"), !form.flag("workReviewed"),
            Set(data.keys).isSubset(of: [
                "kind", "id", "assetId", "fixCount", "proposal", "evidence", "after", "technicianStopped", "form",
            ]),
            Set(form.keys).isSubset(of: [
                "symptom", "root_cause", "action", "notes", "service_result", "verificationFor", "verification",
                "otherVerification", "pendingCode", "fault_codes", "parts", "refrigerant", "unitRefrigerant",
                "workReviewed",
            ]),
            form.rows("parts").allSatisfy({ row in
                Set(row.keys).isSubset(of: ["key", "part_number", "description", "quantity"])
                    && (row["key"] == nil || row["key"] is String)
            }),
            form.rows("refrigerant").allSatisfy({ row in
                Set(row.keys).isSubset(of: ["key", "refrigerant", "charged", "recovered"])
                    && (row["key"] == nil || row["key"] is String)
            }),
            form["service_result"] != nil || form["verificationFor"] != nil
                || form.str("verification").isEmpty && form.str("otherVerification").isEmpty
        else { return nil }
        var copy = fields
        copy["_fixCount"] = "0"
        copy["_evidence"] = "\nclear\n\n"
        copy["result"] = form["service_result"] as? String
        return SupplyRows(copy).reviewableManualDraft ? copy : nil
    }
}

private func sameReading(_ saved: Record, _ current: Record, _ specs: [String: UnitSpec]) -> Bool {
    guard current.str("status") == "active", let card = currentCard(current), card.str("kind") == "test",
        saved.int("cardSeq") == card.int("seq"),
        saved["stepNumber"] == nil || saved.int("stepNumber") == card.int("step"),
        saved["cardTitle"] == nil || saved.str("cardTitle") == card.str("title")
    else { return false }
    let expected = card.obj("expected")
    let prior = saved.obj("expected")
    let source = expected.str("unit")
    let unit = saved.str("unit")
    let text = saved.str("text")
    guard source == prior.str("unit"), expected.number("value") == prior.number("value"),
        expected.number("tolerance") == prior.number("tolerance"),
        let spec = specs[unit], specs[source]?.dimension == spec.dimension,
        convertReading(0, unit, source) != nil
    else { return false }
    return text == "-" || spec.parse(text) != nil
}

private func sameEvidence(_ saved: Record, _ evidence: RepairEvidence?) -> Bool {
    guard let evidence else { return saved["evidence"] is NSNull && saved["after"] is NSNull }
    guard let items = try? JSONSerialization.jsonObject(with: Data(saved.str("evidence").utf8)) as? [Any],
        items.count == 3, items[2] as? String == evidence.unit
    else { return false }
    let value: Record = ["seq": items[0], "before": items[1]]
    return value.int("seq") == evidence.card.int("seq") && value.number("before")?.doubleValue == evidence.before
}

extension Workspace {
    func recovery(_ key: String) -> NoteRecovery? {
        guard key.hasPrefix("earlier:"), !updateRequired, validSession(origin, profile),
            let account = profileScope(origin, profile)
        else { return nil }
        let item = drafts.obj(key)
        let name = item.str("name")
        let raw = item.str("original")
        guard let id = name.components(separatedBy: ":").last, UUID(uuidString: id) != nil,
            let data = try? JSONSerialization.jsonObject(with: Data(raw.utf8)) as? Record
        else { return nil }
        let kind: NoteKind
        let fields: [String: String]
        switch name {
        case "site:" + id:
            guard !data.str("name").trimmed.isEmpty, data.str("name").unicodeScalars.count <= 200,
                data.str("address").unicodeScalars.count <= 500
            else { return nil }
            if data.str("kind") == "existing" {
                guard UUID(uuidString: data.id) != nil, data["version"] == nil || data.int("version") > 0,
                    data["address"] == nil || data.nullableString("address")
                else { return nil }
            } else if data.str("kind") != "new" || !data.nullableString("address") || data["id"] != nil {
                return nil
            }
            kind = .site
            fields = ["mode": "new", "site": data.str("name"), "address": data.str("address")]
        case "repair:job:" + id, "repair:session:" + id:
            let standalone = name == "repair:job:" + id
            guard let form = archivedRepair(data, standalone ? "job" : "session", id) else { return nil }
            kind = standalone ? .job : .session
            fields = form
        case id, "reading:\(data.int("cardSeq")):" + id:
            let prior = data.obj("expected")
            guard data.int("cardSeq") > 0, !data.str("text").isEmpty, !data.str("unit").isEmpty,
                data["stepNumber"] == nil || (1...40).contains(data.int("stepNumber")),
                data["cardTitle"] == nil || !data.str("cardTitle").trimmed.isEmpty,
                !prior.str("unit").isEmpty, convertReading(0, data.str("unit"), prior.str("unit")) != nil,
                timestamp(data.str("savedAt")) != nil, prior.number("value")?.doubleValue.isFinite == true,
                prior["tolerance"] == nil || prior.number("tolerance") != nil
            else { return nil }
            kind = .reading
            fields = ["reading": data.str("text"), "unit": data.str("unit")]
        default: return nil
        }
        return NoteRecovery(
            key: key, account: account, name: name, raw: raw, id: id, epoch: epoch, kind: kind, data: data,
            fields: fields)
    }

    /// Only a deliberate action checks current access. Keep the original for
    /// comparison and never issue a mutation or apply an offline cache fallback.
    func recoverNote(_ note: NoteRecovery, _ specs: [String: UnitSpec]) async throws -> Route {
        try expireIfNeeded()
        guard note.matches(self) else { throw changedNote }
        let data = note.data
        let session = note.kind == .session || note.kind == .reading
        var fields = note.fields
        if note.kind == .site, data.str("kind") == "existing" {
            let site = try await get("/sites/" + data.id)
            guard !site.flag("saved"), site.id == data.id, site.int("version") >= max(1, data.int("version")),
                !site.str("name").trimmed.isEmpty
            else { throw changedNote }
            fields["siteId"] = site.id
            fields["siteVersion"] = String(site.int("version"))
            fields["site"] = site.str("name")
            fields["selectedSite"] = site.str("name")
            fields["address"] = site.str("address")
        }
        let record = session ? try await get("/sessions/" + note.id) : [:]
        let id = session ? record.str("job_id") : note.id
        guard !record.flag("saved"), UUID(uuidString: id) != nil, note.matches(self) else { throw changedNote }
        // Read unfiltered fix IDs. A hidden older report still counts on a reopened job.
        let job = try checkedJob(await get("/jobs/" + id, save: false))
        try expireIfNeeded()
        try Task.checkCancellation()
        let user = profile.obj("user").id
        let version = job.int("version")
        let asset = job.str("asset_id")
        let summary = job.obj("session")
        guard note.matches(self), job.id == id, assignedWork(job, user), !job.flag("pending"), !job.flag("saved"),
            !queue.contains(where: { $0.str("resource_id") == id || session && $0.str("resource_id") == note.id }),
            try cached("/jobs/" + id).int("version") <= version
        else { throw changedNote }
        var visit: Record = [:]
        if session {
            visit = displayVisit(keepingSteps(try cached("/sessions/" + note.id), summary))
            guard visit.id == note.id, visitWritable(job, visit, user, queue),
                summary.str("status") == visit.str("status"),
                job.obj("asset").id == asset, UUID(uuidString: asset) != nil, !missingStep(visit),
                summary["equipment_at_start"] == nil || summary.obj("equipment_at_start").id == asset,
                visit["equipment_at_start"] == nil || visit.obj("equipment_at_start").id == asset,
                !visit.rows("events").isEmpty
            else { throw changedNote }
        } else {
            guard job["session"] == nil || job["session"] is NSNull || summary.str("status") == "abandoned",
                job.previousRepairs == data.int("fixCount")
            else { throw changedNote }
        }
        let route: Route
        switch note.kind {
        case .site:
            guard job["asset_id"] == nil || job["asset_id"] is NSNull,
                job["asset"] == nil || job["asset"] is NSNull, job.previousRepairs == 0
            else { throw changedNote }
            if version == 1 { fields["_jobSite"] = id }
            route = Route(.identify, id, "", version)
        case .reading:
            guard sameReading(data, visit, specs) else { throw changedNote }
            route = Route(.reading, note.id, id, data.int("cardSeq"))
        case .job, .session:
            guard data.str("assetId") == asset, job.obj("asset").id == asset else { throw changedNote }
            let stopped = visit.rows("events").contains(where: safetyStop)
            let cause = acceptedCause(visit)
            let evidence = repairReading(visit, specs)
            if data.int("proposal") > 0 {
                let decision = visit.rows("events").last { $0.str("kind") == "conclusion_accepted" }
                guard !data.flag("technicianStopped"), let cause,
                    decision?.obj("payload").int("card_seq") == data.int("proposal")
                else { throw changedNote }
                fields["proposal"] = cause
            }
            fields["_evidence"] = [
                visit.id, stopped ? "held" : "clear", acceptedIdentity(visit), evidence?.identity ?? "",
            ].joined(separator: "\n")
            if !stopped, !data.flag("technicianStopped"), sameEvidence(data, evidence) {
                if let after = data.number("after")?.doubleValue {
                    guard evidence?.spec.parse(plainNumber(after)) == after else { throw changedNote }
                    fields["after"] = plainNumber(after)
                }
                fields["result"] = data.obj("form")["service_result"] as? String
            }
            guard let count = repairCount(job) else { throw changedNote }
            fields["_fixCount"] = String(count)
            route = Route(.repair, id, asset, version)
        }
        guard drafts[route.draft] == nil else {
            throw ServiceError("An editable draft already exists. Both copies are still in Saved drafts.")
        }
        try saveDraft(route.draft, fields: fields)
        return route
    }
}
