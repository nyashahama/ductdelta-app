import Foundation

/// Retain the values reviewed in the sheet, never a live reference to the job.
struct JobActions: Identifiable, Equatable {
    let id: String
    let version: Int
    let context, status, refusalID, reviewLabel: String
    let canCancel: Bool
    fileprivate let account, creation, unit: String
    fileprivate let generation: Int
    var local: Bool { !creation.isEmpty }
}

func jobStatus(_ job: Record, offline: Bool) -> String {
    if !job.str("cancel_refusal").isEmpty { return JobStrings.cancelReview }
    if job.flag("refused") { return SyncStrings.attention }
    if job.flag("pending") {
        let operation =
            job.flag("cancelling")
            ? JobStrings.cancelling : job.str("pending_operation").fallback(JobStrings.saving)
        return offline ? JobStrings.waiting(operation) : operation
    }
    return job.str("status") == "in_progress" ? DayStrings.inProgress : job.str("status").words
}

// The original POST's UUIDv7 records the local creation time. The job ID
// itself may have been reserved much earlier when the draft was started.
private func openingTime(_ job: Record) -> Date? {
    if let opened = timestamp(job.str("opened_at")) { return opened }
    guard let id = UUID(uuidString: job.str("pending_creation")), id.uuid.6 >> 4 == 7,
        let ms = Int64(id.uuidString.replacingOccurrences(of: "-", with: "").prefix(12), radix: 16)
    else { return nil }
    return Date(timeIntervalSince1970: Double(ms) / 1000)
}

private func emptyJobHistory(_ row: Record) -> Bool {
    ["session", "closed_at", "fix_record_id"].allSatisfy { row[$0] == nil || row[$0] is NSNull }
        && ["ended_diagnoses", "fix_record_ids"].allSatisfy { key in
            row[key] == nil || row[key] is NSNull || (row[key] as? [Any])?.isEmpty == true
        }
}

extension Workspace {
    private func actionContext(_ job: Record) -> String {
        let reference = singleLine(job.str("external_ref"))
        let asset = withJobSite(job).obj("asset")
        let place = singleLine(asset.str("site_name")).fallback(singleLine(asset.str("site_address")))
        let issue = singleLine(job.str("reported_fault"))
        var lines = reference.isEmpty ? [] : [JobStrings.workOrder(reference)]
        lines.append(place.fallback(issue).fallback(Page.new.title))
        if let time = openingTime(job) {
            let formatter = DateFormatter()
            formatter.locale = Locale(identifier: "en_US_POSIX")
            formatter.timeZone = TimeZone(identifier: profile.obj("tenant").str("time_zone")) ?? .gmt
            formatter.dateFormat = "d MMM yyyy, HH:mm:ss"
            lines.append(JobStrings.openedAt(formatter.string(from: time)))
        } else {
            lines.append(JobStrings.unknownTime)
        }
        return lines.joined(separator: "\n")
    }

    // Check the complete saved job as well as the screen. A denied session
    // or report may have been removed from the display copy.
    private func canCancelServerJob(_ job: Record) -> Bool {
        let id = job.id
        let user = profile.obj("user")
        let tenant = profile.obj("tenant").id
        guard validReportSession(id), id != "00000000-0000-0000-0000-000000000000",
            (1...Int(Int32.max)).contains(job.int("version")), let context = reportContext(id),
            context.job.id == id, !context.blocked.contains("/jobs/" + id),
            context.job.int("version") == job.int("version"),
            ["asset_id", "external_ref", "reported_fault", "opened_at"].allSatisfy({
                context.job.str($0) == job.str($0)
            }),
            [job, context.job].allSatisfy({ row in
                row.str("assigned_to") == user.id && row.str("status") == "open"
                    && row.str("pending_creation").isEmpty && !row.flag("pending") && !row.flag("refused")
                    && !row.flag("cancelling") && emptyJobHistory(row)
                    && (row.obj("asset").isEmpty || row.obj("asset").id == row.str("asset_id"))
                    && (row["tenant_id"] == nil || row.str("tenant_id") == tenant)
            })
        else { return false }
        return !queue.contains { row in
            let path = row.str("path")
            let body = row.obj("body")
            return row.str("resource_id") == id || body.str("job_id") == id || path == "/v1/jobs" && body.id == id
                || path == "/v1/jobs/" + id || path.hasPrefix("/v1/jobs/\(id)/")
        }
    }

    func jobActions(_ job: Record) -> JobActions {
        let creation = job.str("pending_creation")
        let refusal = queue.first { refusedCancellation($0, job.id) }
        let changed = [409, 412].contains(refusal?.int("status") ?? 0)
        let label = changed ? JobStrings.refusedChanged : JobStrings.refused
        let tenant = profile.obj("tenant").id
        let allowed =
            signedIn && !updateRequired && validSession(origin, profile) && refusal == nil
            && [profile, profile.obj("user"), job].allSatisfy {
                $0["tenant_id"] == nil || $0.str("tenant_id") == tenant
            } && (creation.isEmpty ? canCancelServerJob(job) : canCancelNewJob(job))
        return JobActions(
            id: job.id, version: job.int("version"), context: actionContext(job),
            status: jobStatus(jobView(job, queue), offline: offline), refusalID: refusal?.id ?? "",
            reviewLabel: refusal == nil ? "" : label, canCancel: allowed,
            account: profileScope(origin, profile) ?? "", creation: creation, unit: job.str("asset_id"),
            generation: epoch)
    }

    func queueJobCancellation(_ review: JobActions, _ job: Record) throws {
        try expireIfNeeded()
        let current = jobActions(job)
        guard review.canCancel, current.canCancel, review.generation == epoch, review.account == current.account,
            review.id == current.id, review.version == current.version, review.unit == current.unit,
            review.creation == current.creation, review.context == current.context
        else {
            throw ServiceError(JobStrings.changedBeforeCancel)
        }
        if review.local { return try queueNewJobCancellation(job, epoch: review.generation) }
        let latest = try cached("/jobs/" + review.id)
        guard actionContext(latest) == review.context else {
            throw ServiceError(JobStrings.siteChanged)
        }
        try enqueue([change(review.id, "/jobs/\(review.id)/cancel", [:], version: review.version)])
    }
}

extension FieldModel {
    func cancelJob(_ review: JobActions) {
        perform { [self] in
            guard route.page == .job, route.id == review.id else { return }
            do { try workspace.queueJobCancellation(review, record) } catch let issue as ServiceError {
                throw issue
            } catch {
                throw ServiceError(JobStrings.cannotCancel)
            }
            try await open(Route(.day), replace: true, cachedDay: true)
            if !workspace.offline { resume() }
        }
    }
}
