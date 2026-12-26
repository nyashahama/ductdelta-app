import Foundation

// A diagnosis can start without advancing the job version. Both the visit
// and the repair history belong to the draft, even when its key is unchanged.
func repairCount(_ job: Record) -> Int? {
    let latest = job.str("fix_record_id")
    guard job["fix_record_id"] == nil || job["fix_record_id"] is NSNull || validReportSession(latest) else {
        return nil
    }
    if job["fix_record_ids"] == nil || job["fix_record_ids"] is NSNull { return latest.isEmpty ? 0 : 1 }
    guard let ids = job["fix_record_ids"] as? [String], ids.allSatisfy(validReportSession),
        Set(ids.map { $0.lowercased() }).count == ids.count, latest.isEmpty || ids.first == latest
    else { return nil }
    return ids.count
}

func repairMatches(_ form: Record, _ job: Record) -> Bool {
    guard let count = repairCount(job) else { return false }
    if form["_fixCount"] == nil { return count == 0 }
    return form.str("_fixCount") == String(count)
}

private func currentDiagnosis(_ job: Record) -> String {
    let summary = job.obj("session")
    return ["active", "concluded"].contains(summary.str("status")) ? summary.id : ""
}

func earlierReport(_ form: Record, _ job: Record) -> Bool {
    guard !form.isEmpty else { return false }
    guard repairMatches(form, job) else { return true }
    let source = form.str("_evidence").prefix(while: { $0 != "\n" })
    let visit = job.obj("session")
    // Retire guidance from this abandoned visit using the safety path in
    // reviewRepair. It will preserve only the technician's own observations.
    if guidedRepair(form), !source.isEmpty, visit.id == source, visit.str("status") == "abandoned" { return false }
    return source != currentDiagnosis(job)
}

struct EarlierRepair: Hashable {
    let source: Route, target: Route
    let sameUnit: Bool, canMove: Bool, currentDraft: Bool
    let message: String, text: String
    fileprivate let removal: DraftRemoval
    fileprivate let diagnosis: String, status: String, visit: Data, history: [String]
    fileprivate let identity: [String]
}

extension Workspace {
    func earlierRepair(_ source: Route) -> EarlierRepair? {
        let user = profile.obj("user").id
        let tenant = profile.obj("tenant").id
        let form = drafts.obj(source.draft)
        guard source.page == .repair, source.version > 0, validReportSession(source.id),
            validReportSession(source.context), !form.isEmpty, let fields = form as? [String: String],
            validSession(origin, profile), let removal = draftRemoval(source.draft),
            let context = reportContext(source.id),
            !context.blocked.contains(source.path), !context.blocked.contains("/assets/" + source.context),
            let job = try? checkedJob(context.job), job.id == source.id, assignedWork(job, user),
            job.obj("assignee").isEmpty || job.obj("assignee").flag("active"),
            [job, job.obj("asset"), job.obj("assignee"), job.obj("session")].allSatisfy({
                !$0.flag("refused") && ($0["tenant_id"] == nil || $0.str("tenant_id") == tenant)
            })
        else { return nil }
        let unit = job.obj("asset")
        let sameUnit = source.context == job.str("asset_id") && source.context == unit.id
        let target = Route(.repair, source.id, job.str("asset_id"), job.int("version"))
        let previous = String(form.str("_evidence").prefix(while: { $0 != "\n" }))
        let diagnosis = currentDiagnosis(job)
        guard !context.blocked.contains("/sessions/" + diagnosis),
            !context.blocked.contains("/sessions/" + previous),
            !sameUnit || target != source || earlierReport(form, job)
        else { return nil }

        let hasCurrent = target != source && drafts[target.draft] != nil
        let guided = guidedRepair(form)
        let notes = guided ? fields.filter { ["symptom", "notes"].contains($0.key) } : fields
        let text = editSummary(notes, earlier: true)
        var canMove = false
        var stamp = Data()
        let message: String
        if !sameUnit {
            message =
                job.str("asset_id").isEmpty
                ? "Check the unit on the job. This draft stays separate."
                : "The unit changed. Keep this draft separate from the current equipment."
        } else if !repairMatches(form, job) {
            message = "This job may have been reopened after a repair. This draft stays with the earlier visit."
        } else if !previous.isEmpty || guided || !form.str("_original").isEmpty {
            message = "This report belongs to an earlier visit. Only your own notes can be used for reference."
        } else if hasCurrent {
            message = "A separate draft is already saved for this visit. Both drafts are on this phone."
        } else if !validReportSession(diagnosis) || source.version > target.version {
            message = "The work order changed. Review this earlier draft separately."
        } else if queue.contains(where: {
            [job.id, diagnosis, unit.id].contains($0.str("resource_id")) || $0.obj("body").str("job_id") == job.id
        }) {
            message = "Check Sync before moving this report. Your draft is still on this phone."
        } else if let saved = try? cached("/sessions/" + diagnosis), visitWritable(job, saved, user, queue),
            saved["tenant_id"] == nil || saved.str("tenant_id") == tenant,
            !saved.flag("refused"), !saved.flag("missing"), !missingStep(keepingSteps(saved, job.obj("session"))),
            !displayVisit(saved).rows("events").contains(where: safetyStop),
            let bytes = try? JSONSerialization.data(withJSONObject: saved, options: .sortedKeys)
        {
            stamp = bytes
            canMove = true
            message = "You started this report before diagnosis. Review your work before moving it to this visit."
        } else {
            message = "Review the current diagnosis before using this report. Your draft is still on this phone."
        }
        return EarlierRepair(
            source: source, target: target, sameUnit: sameUnit, canMove: canMove,
            currentDraft: hasCurrent && sameUnit,
            message: message, text: text, removal: removal, diagnosis: diagnosis,
            status: job.obj("session").str("status"),
            visit: stamp, history: job.strings("fix_record_ids"),
            identity: [
                unit.str("serial"), unit.str("site_id"), job.str("fix_record_id"), job.str("status"),
                job.str("reported_fault"),
            ])
    }

    // No requests or suspension between the confirmation check and journal write.
    func adoptEarlierRepair(_ review: EarlierRepair) throws -> Route {
        try expireIfNeeded()
        guard review.canMove, earlierRepair(review.source) == review,
            let fields = drafts[review.source.draft] as? [String: String],
            let job = reportContext(review.source.id)?.job, let count = repairCount(job)
        else {
            throw ServiceError("The visit or draft changed. Check both drafts again.")
        }
        var next = reviewRepair(fields, review.diagnosis + "\nclear\n\n", false)
        next["_repairAtPlan"] = nil
        next["_fixCount"] = String(count)
        if review.source == review.target {
            try saveDraft(review.source.draft, fields: next)
        } else {
            try movePlanRepair(review.source.draft, review.target.draft, next)
        }
        return review.target
    }
}
