import Foundation

struct RepairLinks {
    let title: String
    let earlier: [Route]
}

extension Workspace {
    func repairLinks(_ job: Record) -> RepairLinks {
        let empty = RepairLinks(title: JobStrings.recordRepair, earlier: [])
        guard assignedWork(job, profile.obj("user").id), !job.flag("pending"), !job.flag("refused"), !job.id.isEmpty
        else { return empty }
        let current = Route(.repair, job.id, job.str("asset_id"), job.int("version"))
        let form = drafts.obj(current.draft)
        let title =
            form.isEmpty
            ? empty.title : earlierReport(form, job) ? JobStrings.earlierRepair : JobStrings.resumeRepair
        let earlier = drafts.keys.compactMap { key -> Route? in
            guard let next = Route(draft: key), next.page == .repair, next.id == current.id, next != current,
                next.draft == key,
                earlierRepair(next) != nil
            else { return nil }
            return next
        }.sorted { ($0.version, $0.context) > ($1.version, $1.context) }
        return RepairLinks(title: title, earlier: earlier)
    }
}

struct ReportSymptom {
    let reference: String, label: String, hint: String
    let editable: Bool
}

func reportSymptom(_ job: Record, _ visit: Record, _ fields: [String: String]) -> ReportSymptom {
    let summary = job.obj("session")
    let active = ["active", "concluded"].contains(summary.str("status"))
    let current =
        active && !visit.id.isEmpty && visit.id == summary.id && visit.str("job_id") == job.id
        && !visit.flag("refused")
    let symptom =
        current
        ? visit.rows("events").first { $0.str("kind") == "symptom" }?.obj("payload").str("text").trimmed ?? "" : ""
    let issue = job.str("reported_fault").trimmed
    let source = symptom.fallback(issue)
    let label = symptom.isEmpty ? JobStrings.issue : ReportStrings.diagnosisSymptom
    return ReportSymptom(
        reference: source == fields["symptom"]?.trimmed ? "" : source, label: label,
        hint: active
            ? ReportStrings.useDiagnosis : issue.isEmpty ? ReportStrings.observed : IssueStrings.useReported,
        editable: !active || fields["symptom"] != nil)
}
