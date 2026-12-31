import Foundation

func refusedCancellation(_ row: Record, _ jobID: String) -> Bool {
    !jobID.isEmpty && !row.id.isEmpty && row["error"] != nil && row.str("resource_id") == jobID
        && row.str("method") == "POST" && row.str("path") == "/v1/jobs/\(jobID)/cancel"
}

func separateCancellation(_ row: Record, _ jobID: String) -> Bool {
    refusedCancellation(row, jobID) && (400...499).contains(row.int("status"))
        && ![401, 403, 404, 410].contains(row.int("status"))
}

// Keep the review link without locking an existing job. An access refusal,
// an unconfirmed creation or another outstanding change still blocks work.
private func canContinueJob(_ job: Record, _ rows: [Record]) -> Bool {
    guard rows.count == 1, let row = rows.first, separateCancellation(row, job.id),
        job.int("version") > 0, job.str("pending_creation").isEmpty, !job.flag("refused"),
        !job.flag("pending")
    else { return false }
    return true
}

/// Fold only related changes into the work-order preview. A locally selected
/// unit must never supersede a newer server assignment.
func jobView(_ original: Record, _ queue: [Record]) -> Record {
    let id = original.id
    let session = original.obj("session").id
    let rows = queue.filter { row in
        (row.str("resource_id") == id && !previousClose(row, original))
            || (!session.isEmpty && row.str("resource_id") == session
                && (row.str("path").hasSuffix("/close") || row.str("path").hasSuffix("/abandon")))
    }
    guard !rows.isEmpty else { return original }
    let creating = rows.first {
        $0.str("method") == "POST" && $0.str("path") == "/v1/jobs" && $0.obj("body").id == id
    }
    var job = original
    if let creating, original.int("version") == 0 {
        job = creating.obj("body").adding(["status": "open", "version": 1])
        job["pending_creation"] = creating.id
    }
    if let cancellation = rows.first(where: { refusedCancellation($0, id) }) {
        job["cancel_refusal"] = cancellation.id
        if canContinueJob(original, rows) { return job }
    }
    let refused = rows.contains { $0["error"] != nil }
    job["pending"] = true
    job["refused"] = refused
    job["cancelling"] =
        !refused
        && rows.contains {
            $0.str("method") == "POST" && $0.str("path") == "/v1/jobs/\(id)/cancel"
        }
    if !refused {
        if job.flag("cancelling") {
            job["pending_operation"] = JobStrings.cancelling
        } else if rows.contains(where: { $0.str("path").hasSuffix("/abandon") }) {
            job["pending_operation"] = JobStrings.ending
        } else if rows.contains(where: { $0.str("path").hasSuffix("/close") }) {
            job["pending_operation"] = JobStrings.closing
        } else if rows.contains(where: { $0.str("method") == "PATCH" && !$0.obj("body").str("asset_id").isEmpty }) {
            job["pending_operation"] = JobStrings.selecting
        } else if creating != nil {
            job["pending_operation"] = JobStrings.creating
        }
    }
    job["can_identify"] = !refused && creating != nil && rows.count == 1 && job.str("asset_id").isEmpty
    guard !refused,
        let patch = rows.last(where: { $0.str("path") == "/v1/jobs/" + id && $0.str("method") == "PATCH" }),
        patch.str("if_match") == "\"\(job.int("version"))\""
    else { return job }
    let unit = patch.obj("body").str("asset_id")
    guard !unit.isEmpty else { return job }
    let added = rows.first { $0.str("path") == "/v1/assets" && $0.obj("body").id == unit }
    var asset = patch.obj("unit_preview").id == unit ? patch.obj("unit_preview") : added?.obj("body") ?? [:]
    if let site = rows.first(where: { $0.str("path") == "/v1/sites" && $0.obj("body").id == asset.str("site_id") })?
        .obj("body")
    {
        asset["site_name"] = site.str("name")
        asset["site_address"] = site.str("address")
    }
    if job.str("asset_id").isEmpty && job.obj("asset").id.isEmpty { job["first_unit_link"] = patch.id }
    job["asset_id"] = unit
    job["asset"] = asset.id == unit ? asset : ["id": unit]
    return job
}

// A lead can view the team's jobs. The API reserves field mutations for
// the assignee. A deep link, stale step or saved draft must not bypass this.
func assignedWork(_ job: Record, _ user: String) -> Bool {
    !user.isEmpty && job.str("assigned_to") == user && ["open", "in_progress"].contains(job.str("status"))
}

func visitWritable(_ job: Record, _ session: Record, _ user: String, _ changes: [Record]) -> Bool {
    let link = job.obj("session")
    let asset = session.obj("equipment_at_start").id
    guard assignedWork(job, user), !session.id.isEmpty, link.id == session.id,
        link.str("job_id") == job.id, session.str("job_id") == job.id,
        ["active", "concluded"].contains(link.str("status")),
        ["active", "concluded"].contains(session.str("status")),
        !job.str("asset_id").isEmpty, asset.isEmpty || asset == job.str("asset_id")
    else { return false }
    // A later check can reopen a diagnosis. An older active log cannot
    // override a conclusion already known from the work order.
    if link.str("status") == "concluded", session.str("status") == "active",
        link.int("step_count") >= session.int("step_count")
    {
        return false
    }
    let pending = changes.filter { change in
        let target = change.str("resource_id")
        let path = change.str("path")
        return (target == job.id && !previousClose(change, job))
            || target == session.id && (path.hasSuffix("/abandon") || path.hasSuffix("/close"))
    }
    return pending.isEmpty || canContinueJob(job, pending)
}

func safetyLog(_ job: Record) -> Record? {
    job.rows("ended_diagnoses").filter {
        validEditID($0.id) && $0.str("job_id") == job.id && $0.flag("safety_reported")
    }
    .max {
        (reportTime($0.str("ended_at")) ?? .distantPast, $0.id) < (
            reportTime($1.str("ended_at")) ?? .distantPast, $1.id
        )
    }
}
