import Foundation

struct VisitText {
    let text: String
    let problem: String
    var enabled: Bool { !text.isEmpty && problem.isEmpty }

    init(_ value: String) {
        text = value.trimmed
        if text.utf8.contains(0) {
            problem = CommonStrings.unsupported
        } else if text.unicodeScalars.count > 4000 {
            problem = VisitStrings.noteLimit
        } else {
            problem = ""
        }
    }
}

// The same visit can reopen immediately. Keep keyboard callbacks scoped
// to one presentation of the sheet, even during the dismissal animation.
final class VisitNoteEditor {
    let target: VisitTools
    private var open = true

    init(_ target: VisitTools) { self.target = target }

    func accepts(_ current: VisitTools?) -> Bool { open && current == target }

    enum Exit { case close, save }

    // Close keeps a failed draft on the visit, where the technician can retry.
    // Save must leave the editor open until the latest text is safe.
    func finish(_ exit: Exit, current: VisitTools?, writeDraft: () -> Bool) -> Bool {
        guard accepts(current) else {
            close()
            return false
        }
        if !writeDraft() && exit == .save { return false }
        close()
        return true
    }

    func close() { open = false }
}

// A note belongs to a visit, even if its current question changes.
struct VisitTools: Hashable {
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
                throw ServiceError(VisitStrings.checkNote)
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
                throw ServiceError(VisitStrings.jobChanged)
            }
            try await open(Route(page, job.id, target.unit, job.int("version")))
        }
    }
}
