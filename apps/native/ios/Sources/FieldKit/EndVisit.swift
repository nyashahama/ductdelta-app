import Foundation

let endReasons = [
    ("fixed_without_app", "Fixed without guidance"), ("wrong_asset", "Wrong unit"),
    ("escalated", "Contacted a lead"), ("other", "Other"),
]

func endReason(_ value: String) -> String {
    endReasons.first { $0.0 == value }?.1 ?? ""
}

// Keep the original wording available, even for a retired reason.
struct EndRequest {
    let reason, note: String
    init?(_ row: Record) {
        let visit = row.str("resource_id")
        let body = row.obj("body")
        guard validReportSession(visit), validReportSession(row.id), validReportSession(body.str("event_id")),
            row.str("method") == "POST", row.str("path") == "/v1/sessions/" + visit + "/abandon",
            row["blob"] == nil, !body.str("reason").trimmed.isEmpty
        else { return nil }
        reason = endReason(body.str("reason")).fallback(body.str("reason"))
        note = body.str("note")
    }
}

// Freeze everything the technician is about to give up. Autosaving these
// same fields while the prompt is open doesn't change the decision.
struct VisitEnding: Hashable {
    let target: VisitTools
    let fields: [String: String]
    let drafts: [String: String]

    init(_ target: VisitTools, _ fields: [String: String], _ edits: Record) {
        self.target = target
        self.fields = fields
        let key = Route(.visit, target.id, target.job).draft
        drafts = endingDrafts(edits, job: target.job, visit: target.id, closing: false).filter { $0.key != key }
    }

    var reason: String { fields["end"] ?? "" }
    var note: String { fields["endNote"]?.trimmed ?? "" }
    var problem: String {
        if endReason(reason).isEmpty { return "Choose a reason." }
        if note.utf8.contains(0) { return "Remove the unsupported character." }
        if note.unicodeScalars.count > 2000 { return "Use up to 2,000 characters." }
        return ""
    }
    private var losses: [String] {
        let pages = drafts.keys.compactMap { Route(draft: $0)?.page }
        var names = [String]()
        if pages.contains(.repair) { names.append("repair report") }
        if pages.contains(.reading) { names.append("reading") }
        if pages.contains(.visit)
            || fields.contains(where: { !["end", "endNote"].contains($0.key) && !$0.value.trimmed.isEmpty })
        {
            names.append("observation")
        }
        return names
    }
    var label: String { losses.isEmpty ? "End diagnosis" : "End and discard drafts" }
    var detail: String {
        let intro = endReason(reason) + ". The job stays open."
        if losses.isEmpty { return intro + " Guided checks for this visit will end." }
        let list =
            losses.dropLast().joined(separator: ", ") + (losses.count > 1 ? " and " : "") + (losses.last ?? "")
        return intro + " Once the server confirms, this phone will delete the unsent " + list
            + " drafts for this visit."
    }
}

extension Workspace {
    @discardableResult func queueEnd(_ review: VisitEnding) throws -> Record {
        try expireIfNeeded()
        let target = review.target
        let route = Route(.visit, target.id, target.job)
        let job = try cached("/jobs/" + target.job)
        guard signedIn, !updateRequired, review.problem.isEmpty,
            let saved = drafts[route.draft] as? [String: String],
            review == VisitEnding(target, saved, drafts),
            target
                == visitTools(
                    route, job, displayVisit(try cached(route.path)), profile.obj("user").id, queue, epoch)
        else { throw ServiceError("The visit or draft changed. Review it before ending the diagnosis.") }
        var body: Record = ["reason": review.reason, "event_id": uuid7()]
        if !review.note.isEmpty { body["note"] = review.note }
        try enqueue([change(target.id, route.path + "/abandon", body)])
        return job
    }
}

extension FieldModel {
    func endVisit(_ review: VisitEnding) {
        perform { [self] in
            guard visitTarget == review.target, review.fields == fields, flush() else { return }
            let job = try workspace.queueEnd(review)
            clearForm()
            try await open(Route(.job, job.id), replace: true, savedJob: job)
        }
    }
}
