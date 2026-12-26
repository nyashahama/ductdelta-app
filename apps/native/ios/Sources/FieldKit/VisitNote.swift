import Foundation

struct VisitText {
    let text: String
    let problem: String
    var enabled: Bool { !text.isEmpty && problem.isEmpty }

    init(_ value: String) {
        text = value.trimmed
        if text.utf8.contains(0) {
            problem = "Remove the unsupported character."
        } else if text.unicodeScalars.count > 4000 {
            problem = "Use up to 4,000 characters."
        } else {
            problem = ""
        }
    }
}

// A note belongs to a visit, even if its current question changes.
struct VisitTools: Equatable {
    let id: String, job: String, unit: String, epoch: Int

    func note(_ value: String, _ current: VisitTools?) -> Record? {
        let entry = VisitText(value)
        guard current == self, entry.enabled else { return nil }
        return event(id, "note", ["text": entry.text])
    }
}

func visitTools(_ route: Route, _ job: Record, _ session: Record, _ user: String, _ changes: [Record], _ epoch: Int)
    -> VisitTools?
{
    guard route.page == .visit, !route.context.isEmpty, route.context == job.id, route.id == session.id,
        job.obj("asset").id == job.str("asset_id"), visitWritable(job, session, user, changes)
    else { return nil }
    return VisitTools(id: route.id, job: job.id, unit: job.str("asset_id"), epoch: epoch)
}

extension FieldModel {
    var visitTarget: VisitTools? {
        guard route.page == .visit, workspace.signedIn, !locked, !workspace.updateRequired,
            editingResult == nil, !photo.pending
        else { return nil }
        return visitTools(
            route, currentWork, workspace.displayVisit(record), user.id, workspace.queue, workspace.epoch)
    }

    func saveNote(_ target: VisitTools) {
        perform { [self] in
            try workspace.expireIfNeeded()
            guard let row = target.note(field("note"), visitTarget) else {
                throw ServiceError("Review the visit and note before saving.")
            }
            try await save([row], route)
        }
    }

    func visitDestination(_ page: Page, _ target: VisitTools) {
        guard visitTarget == target, [Page.repair, .plan].contains(page) else { return }
        perform { [self] in
            let job = try await workspace.get("/jobs/" + target.job)
            guard
                target
                    == visitTools(
                        route, job, workspace.displayVisit(record), user.id, workspace.queue, workspace.epoch)
            else {
                throw ServiceError("The job changed. Refresh this visit.")
            }
            try await open(Route(page, job.id, target.unit, job.int("version")))
        }
    }
}
