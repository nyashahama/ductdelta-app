import Foundation

/// Keep the displayed evidence separate from the technician's new decision.
/// The immutable snapshot binds a later save to this refusal and assignment.
struct CheckCorrection: Equatable {
    let id: String, job: String, session: String, site: String, serial: String, text: String
    fileprivate let owner: String, unit: String, version: Int, prior: [String], snapshot: Data
}

private func checkID(_ value: String) -> Bool {
    value.range(of: #"^[A-Za-z0-9_-]{1,100}\z"#, options: .regularExpression) != nil
}

// The earlier client wrote the reading before the verification. Preserve
// that line verbatim, even if the original diagnostic card is now offline.
private func queuedEvidence(_ notes: String) -> (reading: String, verification: String, notes: String) {
    let first = notes.components(separatedBy: "\n")[0]
    let measured =
        first.hasPrefix("Repair check (step ") && first.contains("): ") && first.contains(" before, ")
        && first.hasSuffix(" after.")
    let check = serviceCheck(measured ? String(notes.dropFirst(first.count + 1)) : notes, nil)
    return (measured ? first : "", check.verification, check.notes)
}

func refusedCheck(_ row: Record) -> Bool {
    let id = row.str("resource_id")
    let body = row.obj("body")
    let fix = body.obj("fix_record")
    guard row.int("status") == 422, !row.str("error").trimmed.isEmpty, row.str("method") == "POST",
        checkID(id), checkID(row.id), row.str("idempotency_key") == row.id,
        Set(row.keys).isSubset(of: [
            "id", "idempotency_key", "resource_id", "path", "method", "body", "status", "error", "code", "end_job",
            "end_asset", "end_drafts",
        ]),
        row["code"] == nil || row.str("code") == "validation"
    else { return false }
    switch row.str("path") {
    case "/v1/jobs/\(id)/close":
        guard Set(body.keys) == ["expected_asset_id", "expected_fix_count", "fix_record"],
            checkID(body.str("expected_asset_id")), let count = body.number("expected_fix_count") as? Int,
            count >= 0, fix.bool("accepted_brain_conclusion") == false
        else { return false }
    case "/v1/sessions/\(id)/close":
        guard body.count == 1 else { return false }
    default: return false
    }
    let fields = [
        "id", "symptom", "root_cause", "action", "notes", "accepted_brain_conclusion", "service_result",
        "fault_codes", "parts_used", "refrigerant",
    ]
    let result = fix.str("service_result")
    guard Set(fix.keys).isSubset(of: fields), checkID(fix.id), fix.bool("accepted_brain_conclusion") != nil,
        ["restored", "unverified"].contains(result), !fix.str("root_cause").trimmed.isEmpty,
        !fix.str("action").trimmed.isEmpty,
        fix["symptom"] == nil || fix["symptom"] is String,
        fix["notes"] == nil || fix["notes"] is NSNull || fix["notes"] is String,
        let codes = fix["fault_codes"] as? [String], codes.count <= 20,
        let parts = fix["parts_used"] as? [Record], parts.count <= 30,
        let gas = fix["refrigerant"] as? [Record], gas.count <= 5
    else { return false }
    for part in parts {
        guard Set(part.keys).isSubset(of: ["part_number", "description", "quantity"]),
            part["part_number"] is String,
            part["description"] == nil || part["description"] is NSNull || part["description"] is String,
            part.number("quantity")?.doubleValue.isFinite == true
        else { return false }
    }
    for item in gas {
        guard Set(item.keys) == ["refrigerant", "charged_lb", "recovered_lb"], item["refrigerant"] is String,
            item.number("charged_lb")?.doubleValue.isFinite == true,
            item.number("recovered_lb")?.doubleValue.isFinite == true
        else { return false }
    }
    let check = queuedEvidence(fix.str("notes"))
    return !verificationAllowed(result, check.verification, measured: !check.reading.isEmpty)
}

func checkCorrection(_ row: Record, _ queue: [Record], _ user: String, _ assignment: Record, _ visit: Record = [:])
    -> CheckCorrection?
{
    guard refusedCheck(row), !user.trimmed.isEmpty, let job = try? checkedJob(assignment), assignedWork(job, user),
        endMatches(row, job),
        checkID(job.id), checkID(job.str("asset_id")), job.obj("asset").id == job.str("asset_id"),
        let review = conflictReview(row)
    else { return nil }
    let body = row.obj("body")
    let unit = job.obj("asset")
    let link = job.obj("session")
    let latest = job.str("fix_record_id")
    let prior = job["fix_record_ids"] == nil && !latest.isEmpty ? [latest] : job.strings("fix_record_ids")
    guard job["fix_record_id"] == nil || job["fix_record_id"] is NSNull || job["fix_record_id"] is String,
        job["fix_record_ids"] == nil || job["fix_record_ids"] is [String],
        latest.isEmpty || prior.first == latest, prior.allSatisfy(checkID), Set(prior).count == prior.count,
        !prior.contains(body.obj("fix_record").id)
    else { return nil }
    if review.session.isEmpty {
        guard review.job == job.id, body.str("expected_asset_id") == unit.id,
            body.int("expected_fix_count") == prior.count,
            job["session"] == nil || job["session"] is NSNull
                || ["abandoned", "closed"].contains(link.str("status"))
        else { return nil }
    } else {
        let current = visit.isEmpty ? link : visit
        guard job.str("status") == "in_progress", current.id == review.session,
            visitWritable(job, current, user, []), visitWritable(job, link, user, [])
        else { return nil }
    }
    let related = queue.filter {
        $0.id == row.id || $0.str("resource_id") == job.id || $0.str("resource_id") == row.str("resource_id")
    }
    guard related.count == 1, let original = related.first,
        let snapshot = try? JSONSerialization.data(withJSONObject: row, options: .sortedKeys),
        (try? JSONSerialization.data(withJSONObject: original, options: .sortedKeys)) == snapshot
    else { return nil }
    return CheckCorrection(
        id: row.id, job: job.id, session: review.session, site: unit.str("site_name").trimmed,
        serial: unit.str("serial").trimmed, text: review.text, owner: user, unit: unit.id,
        version: job.int("version"), prior: prior, snapshot: snapshot)
}

/// The caller replaces the original row in place under the queue lock.
func correctedCheck(
    _ review: CheckCorrection, _ queue: [Record], _ user: String, _ job: Record, _ visit: Record,
    _ result: String, _ verification: String
) -> Record? {
    let text = singleLine(verification)
    guard text.unicodeScalars.count <= 500, !text.utf8.contains(0), verificationAllowed(result, text),
        let row = queue.first(where: { $0.id == review.id }),
        checkCorrection(row, queue, user, job, visit) == review
    else { return nil }
    let body = row.obj("body")
    let fix = body.obj("fix_record")
    let old = queuedEvidence(fix.str("notes"))
    guard singleLine(old.verification).caseInsensitiveCompare(text) != .orderedSame else { return nil }
    let notes = [old.reading, "Verification: " + text, old.notes].joinedNonEmpty("\n")
    guard notes.unicodeScalars.count <= 4000 else { return nil }
    let corrected = fix.adding(["id": uuid7(), "service_result": result, "notes": notes])
    return change(
        row.str("resource_id"), String(row.str("path").dropFirst(3)), body.adding(["fix_record": corrected])
    ).adding(row.filter { ["end_job", "end_asset", "end_drafts"].contains($0.key) })
}
