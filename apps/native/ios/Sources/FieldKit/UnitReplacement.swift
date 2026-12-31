import Foundation

// The approval is for one ordered set of mutations and the actual draft
// reviewed, including incomplete numbers and the code currently being typed.
struct UnitApproval: Hashable {
    let queue: QueueReview
    let draft: DraftRemoval?
    let target: Route
    let issue: String
    let originalSite: [String]
}

struct UnitReplacement {
    let approval: UnitApproval
    let creation: Record
    let entered, existing: Record
    let fields: [String: String]?
    var target: Route { approval.target }
    var destination: String {
        let unit = [existing.str("model_text"), UnitStrings.shortSerial(existing.str("serial"))].joinedNonEmpty()
        let site = [existing.str("site_name"), existing.str("site_address")].joinedNonEmpty()
        return unit + "\n" + site
    }
    var siteChanged: Bool { entered.str("site_id") != existing.str("site_id") }
    var modelChanged: Bool {
        entered.str("model_text").trimmed.lowercased() != existing.str("model_text").trimmed.lowercased()
    }
    var earlierCopy: Bool { approval.draft?.key.hasPrefix("earlier:") == true }
    var hasPhoto: Bool { creation.str("blob") == "photo" }
    var actionLabel: String { hasPhoto ? UnitStrings.linkAndRemovePhoto : UnitStrings.useExisting }
    var confirmation: String {
        let difference: String
        switch (siteChanged, modelChanged) {
        case (true, true): difference = UnitStrings.confirmDifferentSiteAndModel
        case (true, false): difference = UnitStrings.confirmDifferentSite
        case (false, true): difference = UnitStrings.confirmDifferentModel
        case (false, false): difference = ""
        }
        return [
            difference,
            destination,
            UnitStrings.replaceLocal,
            hasPhoto ? UnitStrings.removeLocalPhoto : "",
            fields == nil ? "" : UnitStrings.keepReport,
        ].joinedNonEmpty("\n\n")
    }
}

private func heldManualFields(_ row: Record, _ job: String, _ unit: String) -> [String: String]? {
    let body = row.obj("body")
    let fix = body.obj("fix_record")
    guard row.str("path") == "/v1/jobs/" + job + "/close", row.str("method") == "POST",
        row["if_match"] == nil, row.id == row.str("idempotency_key"),
        Set(body.keys) == ["expected_asset_id", "expected_fix_count", "fix_record"],
        body.str("expected_asset_id") == unit, body.number("expected_fix_count") as? Int == 0,
        var fields = repairFields(fix, edit: false)
    else { return nil }
    let result = fix.str("service_result")
    if !result.isEmpty {
        fields["result"] = result
        fields[result] = fields.removeValue(forKey: "_previousVerification") ?? ""
    }
    fields["_evidence"] = "\nclear\n\n"
    fields["_fixCount"] = "0"
    return fields
}

extension Workspace {
    // Earlier queues may omit the unit preview. Never borrow an address
    // from a similarly named site or a later identification on another job.
    private func previousSite(_ id: String, _ site: String) -> Record? {
        let draft = drafts.obj(Route(.identify, id, "", 1).draft)
        if !draft.isEmpty {
            guard jobSiteOnly(draft, id), draft.str("siteId") == site, !draft.str("site").trimmed.isEmpty else {
                return nil
            }
            return ["name": draft.str("site"), "address": draft.str("address")]
        }
        let keys = drafts.keys.filter { $0.hasPrefix("earlier:") && drafts.obj($0).str("name") == "site:" + id }
        guard keys.count == 1, let key = keys.first else { return nil }
        return recovery(key)?.selectedSite(site)
    }

    func unitReplacement(_ id: String) -> UnitReplacement? {
        guard queue.first(where: { $0.str("resource_id") == id })?["existing_unit"] != nil,
            let snapshot = queueReview(id), !snapshot.unconfirmed, (2...3).contains(snapshot.count),
            let context = reportContext(id)
        else { return nil }
        let job = context.job
        let tenant = profile.obj("tenant").id
        let version = job.int("version")
        let path = "/jobs/" + id
        let group = queue.filter { $0.str("resource_id") == id }
        let create = group[0]
        let link = group[1]
        let body = create.obj("body")
        let site = body.str("site_id")
        let preview = link.obj("unit_preview")
        let blocked = context.blocked
        func allowed(_ row: Record) -> Bool {
            !row.flag("refused") && (row["tenant_id"] == nil || row.str("tenant_id") == tenant)
        }
        guard job.id == id, assignedWork(job, profile.obj("user").id), firstRepairHistory(job),
            (1..<Int(Int32.max)).contains(version), !job.flag("pending"),
            job["asset_id"] == nil || job["asset_id"] is NSNull, job["asset"] == nil || job["asset"] is NSNull,
            [profile, profile.obj("user"), job, job.obj("assignee"), preview].allSatisfy(allowed),
            !blocked.contains(path), !blocked.contains("/assets/" + body.id), !blocked.contains("/sites/" + site),
            let existing = unitConflict(create, blocked: blocked),
            create["error"] != nil, create["if_match"] == nil,
            create["idempotency_key"] == nil || create.id == create.str("idempotency_key"),
            Set(body.keys).isSubset(of: [
                "id", "site_id", "manufacturer_text", "model_text", "serial", "refrigerant", "voltage",
                "equipment_model_id", "nameplate_photo_key",
            ]),
            body.values.allSatisfy({ $0 is String || $0 is NSNull }),
            create["blob"] == nil
                ? captureKey(create).isEmpty : CaptureTarget(create) == .plate && !captureKey(create).isEmpty,
            Set(group.map(\.id)).count == group.count,
            group.allSatisfy({ item in
                UUID(uuidString: item.id) != nil && queue.filter { $0.id == item.id }.count == 1
            }),
            group.dropFirst().allSatisfy({
                $0["blob"] == nil && ($0["error"] == nil && $0["status"] == nil || $0.int("status") == 424)
            }),
            link.id == link.str("idempotency_key"), link.str("method") == "PATCH", link.str("path") == "/v1" + path,
            link.str("if_match") == "\"\(version)\"", link.obj("body").count == 1,
            link.obj("body").str("asset_id") == body.id,
            !queue.contains(where: { other in
                other.str("resource_id") != id
                    && (other.str("path") == "/v1" + path || other.str("path").hasPrefix("/v1" + path + "/")
                        || other.obj("body").str("job_id") == id || other.obj("body").str("asset_id") == body.id)
            })
        else { return nil }
        var entered = unitPreview(body)
        if link["unit_preview"] != nil {
            guard
                ["id", "site_id", "manufacturer_text", "model_text", "serial"].allSatisfy({
                    body.str($0).utf8.elementsEqual(preview.str($0).utf8)
                })
            else { return nil }
            entered["site_name"] = preview.str("site_name")
            entered["site_address"] = preview.str("site_address")
        } else if let saved = previousSite(id, site) {
            entered["site_name"] = saved.str("name")
            entered["site_address"] = saved.str("address")
        }
        let target = Route(.repair, id, existing.id, version + 1)
        let source = Route(.repair, id, body.id, version + 1)
        let edits = drafts.keys.filter {
            let route = Route(draft: $0)
            return route?.page == .repair && route?.id == id
        }
        let archives = drafts.keys.filter { key in
            key.hasPrefix("earlier:") && drafts.obj(key).str("name").lowercased() == "repair:job:" + id.lowercased()
        }
        var fields: [String: String]?
        var draft: DraftRemoval?
        if let archived = archives.first {
            guard archives.count == 1, group.count == 2, edits.isEmpty, let stamp = draftRemoval(archived),
                let form = recovery(archived)?.firstManualCopy(id, body.id)
            else { return nil }
            fields = form
            draft = stamp
        } else if group.count == 3 {
            guard edits.isEmpty, let form = heldManualFields(group[2], id, body.id) else { return nil }
            fields = form
        } else if !edits.isEmpty {
            guard edits == [source.draft], let stored = draftRemoval(source.draft),
                let form = drafts[source.draft] as? [String: String],
                form["_fixCount"] == "0", form["_evidence"] == "\nclear\n\n", !guidedRepair(form),
                SupplyRows(form).reviewableManualDraft
            else { return nil }
            fields = form
            draft = stored
        }
        let approval = UnitApproval(
            queue: snapshot, draft: draft, target: target, issue: job.str("reported_fault"),
            originalSite: [entered.str("site_name"), entered.str("site_address")])
        return UnitReplacement(
            approval: approval, creation: create, entered: entered, existing: existing, fields: fields)
    }
}
