import Foundation

// A local close has no server version or customer update. Bind the preview
// to its owner and assignment so that a receipt or refusal retires it.
struct QueuedReport: Hashable {
    let id: String, office: String
    fileprivate let scope: String, epoch: Int, report: String, job: String, unit: String, session: String,
        version: Int
}

extension Workspace {
    func queuedReport(_ id: String, _ specs: [String: UnitSpec] = [:]) -> QueuedReport? {
        guard !updateRequired, validSession(origin, profile), let scope = profileScope(origin, profile),
            let row = queue.first(where: { $0.id == id }), row.str("method") == "POST",
            row["error"] == nil, row["status"] == nil, row["blob"] == nil
        else { return nil }
        let resource = row.str("resource_id")
        let path = row.str("path")
        let body = row.obj("body")
        let fix = body.obj("fix_record")
        let guided = path == "/v1/sessions/\(resource)/close"
        guard guided || path == "/v1/jobs/\(resource)/close",
            [id, resource, fix.id].allSatisfy(validReportSession),
            let visit = try? (guided ? cached("/sessions/" + resource) : [:])
        else { return nil }
        let jobID = guided ? visit.str("job_id") : resource
        let user = profile.obj("user").id
        let tenant = profile.obj("tenant").id
        guard validReportSession(jobID), let context = reportContext(jobID),
            let saved = try? cached("/jobs/" + jobID), let confirmed = try? cached("/fix-records/" + fix.id),
            confirmed.isEmpty, !context.blocked.contains("/fix-records/" + fix.id),
            !context.blocked.contains("/jobs/" + jobID)
        else { return nil }

        // A first selection can still be waiting behind an offline creation.
        // Never overlay a replacement on a different confirmed unit.
        let others = queue.filter {
            $0.id != id && [resource, jobID].contains($0.str("resource_id")) && !separateCancellation($0, jobID)
                && !previousClose($0, saved)
        }
        guard
            !others.contains(where: {
                $0["error"] != nil || $0["status"] != nil || $0.str("path").hasSuffix("/close")
                    || $0.str("path").hasSuffix("/abandon")
            })
        else { return nil }
        let job = jobView(saved.isEmpty ? ["id": jobID] : saved, others)
        let unit = job.obj("asset")
        let link = job.obj("session")
        let assignee = job.obj("assignee")
        let creating = saved.isEmpty && !job.str("pending_creation").isEmpty && job["assigned_to"] == nil
        guard job.id == jobID, assignedWork(job, user) || creating, !job.flag("cancelling"),
            assignee["active"] == nil || assignee.flag("active"),
            unit.id == job.str("asset_id"), validReportSession(unit.id),
            saved.str("asset_id").isEmpty || saved.str("asset_id") == unit.id,
            !context.blocked.contains("/assets/" + unit.id),
            [job, unit, assignee, visit, link, visit.obj("equipment_at_start"), fix].allSatisfy({
                !$0.flag("refused") && ($0["tenant_id"] == nil || $0.str("tenant_id") == tenant)
            })
        else { return nil }
        let original = context.job
        let latest = original.str("fix_record_id")
        let prior =
            original["fix_record_ids"] == nil && !latest.isEmpty ? [latest] : original.strings("fix_record_ids")
        guard latest.isEmpty || prior.first == latest, !prior.contains(fix.id) else { return nil }
        if guided {
            guard visit.id == resource, job.str("status") == "in_progress", visitWritable(job, visit, user, others),
                visitWritable(job, link, user, others)
            else { return nil }
        } else {
            guard body.str("expected_asset_id") == unit.id,
                body.number("expected_fix_count") as? Int == prior.count,
                link.isEmpty || ["closed", "abandoned"].contains(link.str("status"))
            else { return nil }
        }
        let symptom = visit.rows("events").first { $0.str("kind") == "symptom" }?.obj("payload").str("text") ?? ""
        let issue = fix.str("symptom").trimmed.fallback(symptom.trimmed).fallback(job.str("reported_fault"))
        let reading = guided ? repairReading(displayVisit(visit), specs) : nil
        guard let text = queuedSummary(fix, unit, issue, reading) else { return nil }
        return QueuedReport(
            id: id, office: text, scope: scope, epoch: epoch, report: fix.id, job: jobID,
            unit: unit.id, session: visit.id, version: job.int("version"))
    }

    func queuedOffice(_ shown: QueuedReport, _ specs: [String: UnitSpec] = [:]) -> String? {
        queuedReport(shown.id, specs) == shown ? shown.office : nil
    }
}

// Match the server's FormatFSMSummary, including pounds and the Unicode limit.
private func queuedSummary(_ fix: Record, _ unit: Record, _ issue: String, _ evidence: RepairEvidence?) -> String? {
    let name = singleLine(unit.str("manufacturer_text") + " " + unit.str("model_text"))
    let serial = singleLine(unit.str("serial")).fallback("N/A")
    guard !name.isEmpty, !issue.trimmed.isEmpty, !fix.str("root_cause").trimmed.isEmpty,
        !fix.str("action").trimmed.isEmpty
    else { return nil }
    var lines = [OfficeStrings.unit(name, serial), OfficeStrings.symptom(singleLine(issue))]
    let codes = fix.strings("fault_codes")
    if !codes.isEmpty { lines.append(OfficeStrings.codes(singleLine(codes.joined(separator: ", ")))) }
    lines.append(OfficeStrings.cause(singleLine(fix.str("root_cause"))))
    lines.append(OfficeStrings.action(singleLine(fix.str("action"))))
    if !fix.str("service_result").isEmpty {
        let result = confirmedResult(fix, evidence)
        lines.append(OfficeStrings.service(serviceResults.first { $0.0 == result }?.1 ?? CommonStrings.review))
    }
    var parts: [String] = []
    var gas: [String] = []
    for part in fix.rows("parts_used") {
        guard let count = part.number("quantity"), count.doubleValue.isFinite else { return nil }
        let detail = singleLine(part.str("description"))
        parts.append(
            OfficeStrings.part(
                singleLine(part.str("part_number")) + (detail.isEmpty ? "" : " (\(detail))"),
                plainNumber(count.doubleValue)))
    }
    for item in fix.rows("refrigerant") {
        guard let recovered = item.number("recovered_lb")?.doubleValue, recovered.isFinite,
            let charged = item.number("charged_lb")?.doubleValue, charged.isFinite
        else { return nil }
        gas.append(
            OfficeStrings.gas(singleLine(item.str("refrigerant")), plainNumber(recovered), plainNumber(charged)))
    }
    if !parts.isEmpty { lines.append(OfficeStrings.parts(parts.joined(separator: "; "))) }
    if !gas.isEmpty { lines.append(OfficeStrings.refrigerant(gas.joined(separator: "; "))) }
    let notes = singleLine(fix.str("notes"))
    if !notes.isEmpty { lines.append(OfficeStrings.notes(notes)) }
    let text = lines.joined(separator: "\n")
    return text.unicodeScalars.count > 1500 ? String(text.unicodeScalars.prefix(1499)) + "…" : text
}
