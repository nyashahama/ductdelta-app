// A preview never becomes the working record. Keep instructions, private
// notes, menu targets and mutation preconditions out of this value.
struct DetailPreview {
    let stamp, title, subtitle, text: String
}

extension Workspace {
    func previewFacts(_ route: Route, _ row: Record) -> DetailPreview? {
        let stamp = savedDetail(route, route.markSaved(row))
        let jobID = route.page == .job ? row.id : row.str("job_id")
        guard !stamp.isEmpty, validEditID(jobID), let context = reportContext(jobID),
            !context.blocked.contains("/jobs/" + jobID)
        else { return nil }
        let owner = profile.obj("user").id
        let job = route.page == .job ? row : context.job
        guard !owner.isEmpty, !profile.obj("tenant").id.isEmpty, job.id == jobID,
            job.str("assigned_to") == owner, !job.flag("refused"), !jobView(job, queue).flag("pending"),
            [job, row, job.obj("asset"), row.obj("equipment_at_start")].allSatisfy({ sameCompany($0, profile) })
        else { return nil }
        if route.page == .report {
            guard readableReport(row, route.id),
                let source = reportOptions(job.id, row, offline: false)?.source,
                source.verified(row, profile) != nil,
                !row.str("root_cause").trimmed.isEmpty
            else { return nil }
            return DetailPreview(
                stamp: stamp, title: visitSymptomPreview(row.str("root_cause")),
                subtitle: source.label, text: visitSymptomPreview(row.str("action")))
        }
        let asset = withJobSite(job).obj("asset")
        guard asset.id == job.str("asset_id") else { return nil }
        var identity = visitUnit(asset)
        var detail = job.str("reported_fault")
        if route.page == .visit || route.page == .log {
            guard job.id == route.context else { return nil }
            if route.page == .visit {
                guard visitWritable(job, row, owner, queue) else { return nil }
            } else {
                identity = visitUnit(row.obj("equipment_at_start"))
                detail = ""
            }
            if let symptom = row.rows("events").first(where: { $0.str("kind") == "symptom" && !$0.flag("pending") })
            {
                detail = symptom.obj("payload").str("text")
            }
        }
        return DetailPreview(
            stamp: stamp, title: identity.title,
            subtitle: [job.str("external_ref"), identity.caption].joinedNonEmpty(),
            text: visitSymptomPreview(detail))
    }
}
