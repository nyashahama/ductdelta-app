import Foundation

// Keep the office confirmation out of the technician's editable and copied
// work. A 409 never grants the phone access to a different work order.
struct RepairConflict: Hashable {
    let job, unit, confirmed, cause, action: String
    let reopened: Bool
    let count: Int

    var message: String {
        reopened
            ? "The job was reopened after another repair. Your report wasn’t sent."
            : "Another repair closed this job. Your report wasn’t sent."
    }

    var summary: Record {
        [
            "job_id": job, "asset_id": unit, "confirmed_at": confirmed, "root_cause": cause, "action": action,
            "status": reopened ? "in_progress" : "closed",
        ]
    }

    func permits(_ next: Record) -> Bool {
        let body = next.obj("body")
        guard next.str("method") == "POST", next.str("path") == "/v1/jobs/" + job + "/close",
            body.str("expected_asset_id") == unit, let newer = body.number("expected_fix_count") as? Int
        else { return false }
        return newer > count
    }
}

func repairConflict(_ row: Record, _ supplied: Record? = nil) -> RepairConflict? {
    guard row.int("status") == 409, !row.str("error").isEmpty, row.str("method") == "POST",
        row["blob"] == nil, validEditID(row.id)
    else { return nil }
    let job = row.str("resource_id")
    let body = row.obj("body")
    let unit = body.str("expected_asset_id")
    let current = supplied ?? row.obj("confirmed_repair")
    let cause = current.str("root_cause").trimmed
    let action = current.str("action").trimmed
    let status = current.str("status")
    guard validEditID(job), validEditID(unit), validEditID(body.obj("fix_record").id),
        row.str("path") == "/v1/jobs/" + job + "/close",
        endMatches(row, ["id": job, "asset_id": unit]),
        current.str("job_id") == job, current.str("asset_id") == unit,
        let count = body.number("expected_fix_count") as? Int, count >= 0,
        ["in_progress", "closed"].contains(status), reportTime(current.str("confirmed_at")) != nil,
        !cause.isEmpty, !action.isEmpty, !cause.utf8.contains(0), !action.utf8.contains(0),
        cause.unicodeScalars.count <= 2000, action.unicodeScalars.count <= 4000
    else { return nil }
    return RepairConflict(
        job: job, unit: unit, confirmed: current.str("confirmed_at"), cause: cause, action: action,
        reopened: status == "in_progress", count: count)
}

// Only a newer confirmed history on this same unit can separate the
// rejected close from active work. Unknown or incomplete lists stay blocked.
func previousClose(_ row: Record, _ job: Record) -> Bool {
    guard let old = repairConflict(row), job.id == old.job, job.str("asset_id") == old.unit,
        job.int("version") > 0, ["closed", "in_progress"].contains(job.str("status")),
        !job.flag("refused"), let count = repairCount(job), count > old.count,
        validEditID(job.str("fix_record_id")),
        !job.strings("fix_record_ids").contains(row.obj("body").obj("fix_record").id)
    else { return false }
    return true
}

extension Workspace {
    func repairComparison(_ row: Record) -> RepairConflict? {
        guard let item = repairConflict(row), signedIn, !updateRequired, validSession(origin, profile),
            let stored = queue.first(where: { $0.id == row.id }), repairConflict(stored) == item,
            let context = reportContext(item.job),
            !context.blocked.contains("/jobs/" + item.job), !context.blocked.contains("/assets/" + item.unit)
        else { return nil }
        if !context.job.isEmpty {
            guard let job = try? checkedJob(context.job), job.id == item.job, job.str("asset_id") == item.unit,
                job.str("assigned_to") == profile.obj("user").id, !job.flag("refused"),
                job["tenant_id"] == nil || job.str("tenant_id") == profile.obj("tenant").id,
                !job.strings("fix_record_ids").contains(where: { context.blocked.contains("/fix-records/" + $0) })
            else { return nil }
        }
        return item
    }
}
