import Foundation

struct ConflictReview {
    let title: String
    let text: String
    let job: String
    let session: String
    let report: String
    let canRecover: Bool
}

/// Apply both halves in one account-scoped journal write after confirmation.
/// This plan has no send action, request ID, upload key or accepted decision.
struct ConflictDraft: Equatable {
    let route: Route
    let fields: [String: String]
    let removeIDs: Set<String>
    let removeDraft: String
}

private func localID(_ value: String) -> Bool {
    value.range(of: #"^[A-Za-z0-9_-]{1,100}\z"#, options: .regularExpression) != nil
}

extension Dictionary where Key == String, Value == Any {
    fileprivate func optionalText(_ key: String) -> Bool {
        self[key] == nil || self[key] is NSNull || self[key] is String
    }
    fileprivate func decimalText(_ key: String) -> String {
        guard let value = number(key)?.doubleValue, value.isFinite else { return "" }
        return plainNumber(value)
    }
}

// Display only known fields. Unknown changes can still be reviewed and copied
// without rendering raw JSON, storage paths or server-supplied identifiers.
func conflictReview(_ row: Record) -> ConflictReview? {
    guard row["error"] != nil else { return nil }
    let id = row.str("resource_id")
    let path = row.str("path")
    let body = row.obj("body")
    let status = row.int("status")
    let post = row.str("method") == "POST"
    let patch = row.str("method") == "PATCH"
    let new = post && path == "/v1/jobs"
    let unit = post && path == "/v1/assets"
    let edit = patch && path == "/v1/fix-records/" + id
    let manual = post && path == "/v1/jobs/\(id)/close"
    let guided = post && path == "/v1/sessions/\(id)/close"
    let fix = edit ? body : body.obj("fix_record")
    let payload = body.obj("payload")
    let visible = body.adding(payload).adding(payload.obj("replacement")).adding(fix)
    let title = changeTitle(row)

    var lines: [String] = []
    func add(_ label: String, _ value: String) {
        if !value.trimmed.isEmpty { lines.append(label + "\n" + value) }
    }
    for (key, label) in [
        ("name", CommonStrings.site), ("reported_fault", JobStrings.issue),
        ("manufacturer_text", UnitStrings.manufacturer),
        ("model_text", UnitStrings.model), ("serial", UnitStrings.serial), ("voltage", UnitStrings.voltage),
        ("text", VisitStrings.observation),
        ("choice", CommonStrings.answer), ("decision", CommonStrings.decision), ("reason", CommonStrings.reason),
        ("note", VisitStrings.noteTitle),
        ("symptom", ReportStrings.symptom), ("root_cause", ReportStrings.cause), ("action", CommonStrings.work),
    ] {
        add(label, key == "reason" ? EndRequest(row)?.reason ?? visible.str(key) : visible.str(key))
    }
    if new && body.id == id { add(CommonStrings.site, row.obj("site_preview").str("name")) }
    if unit { add(UnitStrings.refrigerant, body.str("refrigerant")) }
    let quantity = visible.obj("quantity")
    if !quantity.decimalText("value").isEmpty {
        add(CommonStrings.reading, quantity.decimalText("value") + " " + quantity.str("unit"))
    }
    if edit || manual || guided {
        let result = confirmedResult(fix)
        add(CommonStrings.serviceResult, serviceResults.first(where: { $0.0 == result })?.1 ?? CommonStrings.review)
        add(CommonStrings.notes, fix.str("notes"))
        add(CommonStrings.faults, fix.strings("fault_codes").joined(separator: ", "))
        for (i, part) in fix.rows("parts_used").enumerated() {
            add(
                ReportStrings.part(i + 1),
                [part.str("part_number"), part.str("description"), part.decimalText("quantity")].joinedNonEmpty())
        }
        for (i, gas) in fix.rows("refrigerant").enumerated() {
            add(ReportStrings.refrigerant(i + 1), gas.str("refrigerant"))
            add(ReportStrings.recoveredLabel, gas.decimalText("recovered_lb"))
            add(ReportStrings.chargedLabel, gas.decimalText("charged_lb"))
        }
    }
    let target = localID(id) && ![401, 403, 404, 410].contains(status) ? id : ""
    let rejectedEdit =
        edit && !row.str("error").trimmed.isEmpty && (row["code"] == nil || row.str("code") == "validation")
    let candidate = status == 422 && (new || unit || manual || guided || rejectedEdit) || status == 409 && unit
    return ConflictReview(
        title: title, text: lines.joined(separator: "\n").fallback(title),
        job: unit || manual || path == "/v1/jobs/" + id || path == "/v1/jobs/\(id)/cancel" ? target : "",
        session: guided ? target : "", report: edit ? target : "",
        canRecover: candidate && !target.isEmpty && row["blob"] == nil && captureKey(row).isEmpty)
}

func repairFields(_ fix: Record, edit: Bool) -> [String: String]? {
    let keys = ["root_cause", "action", "notes", "service_result", "fault_codes", "parts_used", "refrigerant"]
    guard Set(fix.keys).isSubset(of: keys + (edit ? [] : ["id", "accepted_brain_conclusion", "symptom"])),
        edit || (localID(fix.id) && fix.bool("accepted_brain_conclusion") == false),
        fix["root_cause"] is String, fix["action"] is String, fix.optionalText("notes"),
        fix["symptom"] == nil || fix["symptom"] is String,
        fix["service_result"] == nil || ["restored", "unverified"].contains(fix.str("service_result")),
        let parts = fix["parts_used"] as? [Record], parts.count <= 30,
        let gas = fix["refrigerant"] as? [Record], gas.count <= 5,
        let codes = fix["fault_codes"] as? [String], codes.count <= 20,
        !codes.contains(where: { $0.contains(",") })
    else { return nil }
    let check = serviceCheck(fix.str("notes"), nil)
    var fields = [
        "root_cause": fix.str("root_cause"), "action": fix.str("action"), "notes": check.notes,
        "codes": codes.joined(separator: ", "), "parts": String(parts.count), "gas": String(gas.count),
    ]
    if !check.verification.isEmpty { fields["_previousVerification"] = check.verification }
    if !edit { fields["symptom"] = fix.str("symptom") }
    for (i, part) in parts.enumerated() {
        guard Set(part.keys).isSubset(of: ["part_number", "description", "quantity"]),
            part["part_number"] is String,
            part.optionalText("description"), !part.decimalText("quantity").isEmpty
        else { return nil }
        fields["part\(i)"] = part.str("part_number")
        fields["desc\(i)"] = part.str("description")
        fields["qty\(i)"] = part.decimalText("quantity")
    }
    for (i, item) in gas.enumerated() {
        guard Set(item.keys) == ["refrigerant", "charged_lb", "recovered_lb"], item["refrigerant"] is String,
            !item.decimalText("charged_lb").isEmpty, !item.decimalText("recovered_lb").isEmpty
        else { return nil }
        fields["type\(i)"] = item.str("refrigerant")
        fields["charged\(i)"] = item.decimalText("charged_lb")
        fields["recovered\(i)"] = item.decimalText("recovered_lb")
    }
    return fields
}

private func identificationFields(_ body: Record, _ link: Record, _ job: Record, _ duplicate: Bool) -> [String:
    String]?
{
    let preview = link.obj("unit_preview")
    let keys = [
        "id", "site_id", "manufacturer_text", "model_text", "serial", "voltage", "refrigerant",
        "equipment_model_id", "nameplate_photo_key",
    ]
    guard job.str("asset_id").isEmpty, job.obj("asset").isEmpty, job.str("fix_record_id").isEmpty,
        job.strings("fix_record_ids").isEmpty, Set(body.keys).isSubset(of: keys),
        keys.allSatisfy(body.optionalText),
        localID(body.id), localID(body.str("site_id")), !body.str("manufacturer_text").trimmed.isEmpty,
        !body.str("model_text").trimmed.isEmpty, !duplicate || !body.str("serial").trimmed.isEmpty,
        link.str("path") == "/v1/jobs/" + job.id, link.str("method") == "PATCH",
        link["blob"] == nil, localID(link.id), link.id == link.str("idempotency_key"),
        link.str("if_match") == "\"\(job.int("version"))\"",
        (link["error"] == nil && link["status"] == nil) || link.int("status") == 424,
        link.obj("body").count == 1, link.obj("body").str("asset_id") == body.id,
        ["id", "site_id", "manufacturer_text", "model_text", "serial"].allSatisfy({
            preview.str($0) == body.str($0)
        }),
        !preview.str("site_name").trimmed.isEmpty
    else { return nil }
    // A 409 opens a search, never a preselected replacement. The technician
    // must compare the serial and site before making a new selection.
    return [
        "mode": duplicate ? "existing" : "new", "unit": body.str("serial"),
        "manufacturer": body.str("manufacturer_text"),
        "model": body.str("model_text"), "serial": body.str("serial"), "refrigerant": body.str("refrigerant"),
        "voltage": body.str("voltage"), "site": preview.str("site_name"), "selectedSite": preview.str("site_name"),
        "siteId": body.str("site_id"), "address": preview.str("site_address"),
    ]
}

private func sameRecord(_ first: Record, _ second: Record) -> Bool {
    guard let bytes = try? JSONSerialization.data(withJSONObject: first, options: .sortedKeys) else { return false }
    return (try? JSONSerialization.data(withJSONObject: second, options: .sortedKeys)) == bytes
}

// Earlier changes may lack edit_source. Only the exact If-Match revision can
// supply it. Never replace a recorded visit or unit with a newer assignment.
private func matchesOriginalEdit(_ row: Record, _ report: Record) -> Bool {
    guard let bound = try? bindEditSource(wireMutation(row), report) else { return false }
    return row["edit_source"] == nil || sameRecord(row.obj("edit_source"), bound.obj("edit_source"))
}

func conflictDraft(
    _ row: Record, _ queue: [Record], _ drafts: Record, _ user: String, _ job: Record, _ visit: Record,
    _ report: Record, access: (Record, Route) -> EditAccess
) -> ConflictDraft? {
    guard !user.trimmed.isEmpty, let review = conflictReview(row), review.canRecover, localID(row.id) else {
        return nil
    }
    let id = row.str("resource_id")
    let path = row.str("path")
    let body = row.obj("body")
    let group = queue.filter { $0.str("resource_id") == id }
    let remove = Set(group.map(\.id))
    let create = ["/v1/jobs", "/v1/assets"].contains(path)
    guard let first = group.first, sameRecord(row, first),
        group.count == (path == "/v1/assets" ? 2 : 1), remove.count == group.count,
        queue.filter({ remove.contains($0.id) }).count == group.count,
        row.str("idempotency_key") == row.id || (create && row["idempotency_key"] == nil),
        !review.report.isEmpty || row["if_match"] == nil
    else { return nil }
    func draft(_ route: Route, _ fields: [String: String], removing: String = "") -> ConflictDraft? {
        var restored = fields
        if drafts[route.draft] != nil {
            let saved = drafts.obj(route.draft)
            guard route.page == .identify, jobSiteOnly(saved, id), saved.str("site") == fields["site"],
                saved.str("address") == fields["address"],
                saved.str("siteId").isEmpty || saved.str("siteId") == fields["siteId"]
            else { return nil }
            if !saved.str("siteVersion").isEmpty { restored["siteVersion"] = saved.str("siteVersion") }
        }
        return ConflictDraft(route: route, fields: restored, removeIDs: remove, removeDraft: removing)
    }
    if path == "/v1/jobs" {
        guard body.id == id, Set(body.keys).isSubset(of: ["id", "reported_fault"]),
            body["reported_fault"] == nil || body["reported_fault"] is String
        else { return nil }
        var fields: [String: String] = [:]
        let key = Route(.identify, id, "", 1).draft
        if row["site_preview"] != nil || drafts[key] != nil {
            // A later edit to the handoff, even just the address, belongs to
            // the original job. Never move or erase it with this recovery.
            fields = newSiteFields(row.obj("site_preview"))
            let expected = fields.merging(["_jobSite": id, "mode": "new"]) { _, value in value }
            guard jobSiteOnly(drafts.obj(key), id), drafts[key] as? [String: String] == expected else { return nil }
        }
        if !body.str("reported_fault").trimmed.isEmpty { fields["fault"] = body.str("reported_fault") }
        guard !fields.isEmpty else { return nil }
        return draft(Route(.new), fields, removing: drafts[key] == nil ? "" : key)
    }
    if !review.report.isEmpty {
        let route = Route(.edit, id, report.str("asset_id"), report.int("version"))
        let parent = report.str("job_id")
        let session = report.str("session_id")
        guard access(report, route).allowed, matchesOriginalEdit(row, report),
            !queue.contains(where: { other in
                let target = other.str("resource_id")
                return other.id != row.id
                    && (target == parent || (!session.isEmpty && target == session)
                        || other.obj("body").obj("fix_record").id == id)
            }),
            let fields = repairFields(body, edit: true)
        else { return nil }
        return draft(route, fields)
    }
    let version = job.int("version")
    let unit = job.str("asset_id")
    guard localID(job.id), assignedWork(job, user), endMatches(row, job), version > 0, !job.flag("pending"),
        job.id == review.job.fallback(visit.str("job_id")),
        !queue.contains(where: { $0.str("resource_id") == job.id && !remove.contains($0.id) })
    else { return nil }
    if review.session.isEmpty {
        let session = job.obj("session")
        guard session.isEmpty || (session.str("job_id") == job.id && session.str("status") == "abandoned") else {
            return nil
        }
        if path == "/v1/assets" {
            guard let fields = identificationFields(body, group[1], job, row.int("status") == 409) else {
                return nil
            }
            return draft(Route(.identify, id, "", version), fields)
        }
        let ids = job.strings("fix_record_ids")
        guard Set(body.keys) == ["expected_asset_id", "expected_fix_count", "fix_record"],
            body.str("expected_asset_id") == unit, body.number("expected_fix_count") as? Int == ids.count,
            job["fix_record_ids"] == nil || job["fix_record_ids"] is [String],
            job.str("fix_record_id").isEmpty || job.str("fix_record_id") == ids.first
        else { return nil }
    } else {
        guard body.count == 1, visit.id == id, visitWritable(job, visit, user, []) else { return nil }
    }
    let fix = body.obj("fix_record")
    guard localID(unit), job.obj("asset").id == unit, !job.strings("fix_record_ids").contains(fix.id),
        let count = repairCount(job), var fields = repairFields(fix, edit: false)
    else { return nil }
    fields["_fixCount"] = String(count)
    fields["_evidence"] = review.session + "\nclear\n\n"
    return draft(Route(.repair, job.id, unit, version), fields)
}
