import Foundation

private let matchChanged = "The job or equipment changed. Check the work order and review the unit again."

private struct UnitKey {
    let manufacturer, serial, tenant: String

    func matches(_ row: Record, _ blocked: Set<String>) -> Bool {
        UUID(uuidString: row.id) != nil && UUID(uuidString: row.str("site_id")) != nil && row.int("version") > 0
            && row.int("site_version") > 0 && !row.str("site_name").trimmed.isEmpty
            && !row.str("model_text").trimmed.isEmpty && !row.flag("refused") && !row.flag("pending")
            && (row["tenant_id"] == nil || row.str("tenant_id") == tenant) && !blocked.contains("/assets/" + row.id)
            && !blocked.contains("/sites/" + row.str("site_id"))
            && row.str("manufacturer_text").lowercased() == manufacturer.lowercased()
            && row.str("serial").utf8.elementsEqual(serial.utf8)
    }
}

// Only comparable equipment and location fields belong in a queued preview.
private let previewKeys = [
    "id", "version", "site_id", "site_version", "site_name", "site_address",
    "manufacturer_text", "model_text", "serial", "refrigerant", "voltage", "equipment_model_id",
]
func unitPreview(_ unit: Record) -> Record {
    unit.filter { previewKeys.contains($0.key) }
}

func samePreview(_ first: Record, _ second: Record) -> Bool {
    previewKeys.allSatisfy { key in
        if key == "version" || key == "site_version" { return first.int(key) == second.int(key) }
        return first.str(key).utf8.elementsEqual(second.str(key).utf8)
    }
}

// A conflict can also mean a reused request key. Require the exact
// equipment key and a different ID before keeping a location.
func unitConflict(_ row: Record, _ supplied: Record? = nil, blocked: Set<String> = []) -> Record? {
    let current = supplied ?? row.obj("existing_unit")
    let body = row.obj("body")
    let key = UnitKey(
        manufacturer: body.str("manufacturer_text").trimmed, serial: body.str("serial").trimmed, tenant: "")
    guard row.int("status") == 409, row.str("path") == "/v1/assets", row.str("method") == "POST",
        UUID(uuidString: row.str("resource_id")) != nil, UUID(uuidString: body.id) != nil,
        UUID(uuidString: body.str("site_id")) != nil, !body.str("model_text").trimmed.isEmpty,
        !key.manufacturer.isEmpty, !key.serial.isEmpty, current["tenant_id"] == nil,
        body.id.lowercased() != current.id.lowercased(), key.matches(current, blocked),
        ["site_address", "voltage", "refrigerant", "equipment_model_id"].allSatisfy({
            current[$0] == nil || current[$0] is NSNull || current[$0] is String
        }),
        current.str("equipment_model_id").isEmpty || UUID(uuidString: current.str("equipment_model_id")) != nil
    else { return nil }
    return unitPreview(current)
}

extension Workspace {
    // Consult the complete job before the cache hides inaccessible repairs or diagnoses.
    private func matchAccess(_ route: Route, _ generation: Int, _ replacing: String) throws -> Set<String> {
        try expireIfNeeded()
        let id = route.id
        let user = profile.obj("user").id
        guard signedIn, !updateRequired, epoch == generation, route.page == .identify,
            UUID(uuidString: id) != nil, route.version > 0, let context = reportContext(id),
            !context.blocked.contains(route.path)
        else { throw ServiceError(matchChanged) }
        let local = context.job.isEmpty
        let job = jobView(local ? ["id": id] : context.job, queue)
        let allowed =
            local
            ? job.flag("can_identify") && ["", user].contains(job.str("assigned_to"))
                && queue.contains {
                    $0.str("resource_id") == id && $0.str("method") == "POST" && $0.str("path") == "/v1/jobs"
                        && $0.obj("body").id == id
                }
            : !job.flag("pending") && assignedWork(job, user)
        let visit = job.obj("session")
        guard allowed, job.id == id, job.int("version") == route.version, !job.flag("refused"),
            job["tenant_id"] == nil || job.str("tenant_id") == profile.obj("tenant").id,
            job.str("asset_id") == replacing, job.obj("asset").id == replacing,
            replacing.isEmpty || !context.blocked.contains("/assets/" + replacing),
            visit.isEmpty || visit.str("status") == "abandoned",
            job.str("fix_record_id").isEmpty, job.strings("fix_record_ids").isEmpty
        else { throw ServiceError(matchChanged) }
        return context.blocked
    }

    // Directory search is a substring match and may span several saved pages.
    // A cached first page for the exact server query alone cannot prove identity.
    private func savedUnit(_ key: UnitKey, _ blocked: Set<String>) throws -> Record? {
        var cursor = ""
        var found: Record?
        repeat {
            let data = try cached(query("/assets", [("q", key.serial), ("cursor", cursor)]))
            for unit in data.rows("items") where key.matches(unit, blocked) {
                guard found == nil else { return nil }
                found = unit
            }
            cursor = data.str("next_cursor")
        } while cursor.hasPrefix("saved-")
        return found
    }

    func unitMatch(
        _ route: Route, _ fields: [String: String], replacing: String = "",
        current: @escaping () -> Bool = { true }
    ) async throws -> Record? {
        let generation = epoch
        func check() throws -> Set<String> {
            try Task.checkCancellation()
            guard current() else { throw CancellationError() }
            return try matchAccess(route, generation, replacing)
        }
        _ = try check()
        let key = UnitKey(
            manufacturer: fields["manufacturer", default: ""].trimmed,
            serial: fields["serial", default: ""].trimmed, tenant: profile.obj("tenant").id)
        guard !key.manufacturer.isEmpty, !key.serial.isEmpty else { return nil }
        var result: Record?
        if !offline {
            let path = query(
                "/assets", [("manufacturer", key.manufacturer), ("serial", key.serial), ("limit", "1")])
            do {
                result = try await get(path) { page in
                    guard let blocked = try? check(), let rows = page["items"] as? [Record],
                        rows.count <= 1, page.str("next_cursor").isEmpty
                    else { return false }
                    return rows.allSatisfy { key.matches($0, blocked) }
                }
            } catch is CancellationError { throw CancellationError() } catch {
                // A failed lookup cannot prevent offline entry. Still recheck the
                // account, form and job before allowing the creation to proceed.
                _ = try check()
                return nil
            }
        }
        let blocked = try check()
        let saved = result == nil || result?.flag("saved") == true
        let candidate = try saved ? savedUnit(key, blocked) : result?.rows("items").first
        guard let unit = candidate, key.matches(unit, blocked) else { return nil }
        let model = fields["model", default: ""].trimmed
        return [
            "unit_match": true, "items": [unitPreview(unit)], "saved": saved,
            "model_changed": !model.isEmpty && model.lowercased() != unit.str("model_text").trimmed.lowercased(),
            "match_epoch": generation, "match_route": route.draft, "match_asset": replacing,
            "match_scope": profileScope(origin, profile) ?? "", "match_fields": fields,
        ]
    }

    func unitMatchSelection(_ route: Route, _ fields: [String: String], _ review: Record, _ unit: Record) throws
        -> Record
    {
        let blocked = try matchAccess(route, review.int("match_epoch"), review.str("match_asset"))
        let key = UnitKey(
            manufacturer: fields["manufacturer", default: ""].trimmed,
            serial: fields["serial", default: ""].trimmed, tenant: profile.obj("tenant").id)
        let path = query("/assets", [("q", key.serial)])
        guard review.flag("unit_match"), review.str("match_route") == route.draft,
            review.str("match_scope") == profileScope(origin, profile),
            review["match_fields"] as? [String: String] == fields,
            review.rows("items").count == 1, let offered = review.rows("items").first,
            !key.manufacturer.isEmpty, !key.serial.isEmpty, key.matches(unit, blocked),
            let latest = try restored(path, review).rows("items").first, key.matches(latest, blocked),
            samePreview(offered, unit), samePreview(offered, latest)
        else { throw ServiceError(matchChanged) }
        return change(route.id, route.path, ["asset_id": unit.id], method: "PATCH", version: route.version)
            .adding(["unit_preview": unitPreview(latest)])
    }
}

extension FieldModel {
    func reviewUnitMatch() async throws -> Bool {
        let target = route
        let original = fields
        let active = activity
        let review = try await workspace.unitMatch(target, original, replacing: record.str("asset_id")) { [self] in
            route == target && activity == active && fields == original && !photo.pending && record.id == target.id
                && record.int("version") == target.version
        }
        results = review ?? [:]
        return review != nil
    }

    func confirmUnitMatch(_ unit: Record) {
        perform { [self] in
            let row: Record
            do { row = try workspace.unitMatchSelection(route, fields, results, unit) } catch {
                results = [:]
                throw error
            }
            try await save([row], Route(.job, route.id))
        }
    }
}
