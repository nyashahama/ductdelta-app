import Foundation

struct VisitNoteLayout {
    let compact: Bool
    let lines: ClosedRange<Int>
    let showsNoteInfo: Bool
    var title: String { showsNoteInfo ? VisitStrings.note : VisitStrings.noteHint }

    init(typing: Bool, height: Double, line: Double, retry: Bool) {
        // The full editor needs seven rows, a heading, an action, 20 pt
        // above, two 16 pt gaps and 14 pt inside both edges of the field.
        let full = 7 * line + max(48, line) + max(60, line + 20) + 80
        // Reserve three lines and a gap for the draft explanation. Use
        // the full field height so its audience stays clear as text grows.
        showsNoteInfo = !typing || height >= full + 16 + 3 * line
        compact = typing && (retry || height < full)
        guard compact else {
            lines = 3...7
            return
        }

        // While typing, the storage warning replaces the title and may
        // take two lines. Keep 12 pt above and below, two 8 pt gaps and
        // 10 pt inside both edges of the field.
        let header = max(48, line * (retry ? 2 : 1))
        let available = height - header - max(48, line + 12) - 60
        let rows = min(7, max(1, Int(available / max(1, line))))
        lines = min(3, rows)...rows
    }
}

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

extension Workspace {
    // A form can outlive the assignment shown when it opened.
    func visitForEntry(_ target: VisitTools, _ route: Route, _ original: Record) throws -> RepairStart {
        let current = try currentDecision(route, original)
        guard target == visitTools(route, current.job, current.visit, profile.obj("user").id, queue, epoch)
        else { throw ServiceError(VisitStrings.changed) }
        return current
    }
}

extension FieldModel {
    // Called on every edit. Visit permissions depend on the assignment and
    // pending changes, never on a replay of the visit's event history.
    var visitTarget: VisitTools? {
        guard route.page == .visit, workspace.signedIn, !locked, !workspace.updateRequired,
            editingResult == nil, !photo.pending
        else { return nil }
        return visitTools(
            route, currentWork, record, user.id, workspace.queue, workspace.epoch)
    }

    func saveNote(_ target: VisitTools, input: String = "note") {
        perform { [self] in
            guard let row = target.note(field(input), visitTarget) else {
                throw ServiceError(VisitStrings.checkNote)
            }
            _ = try workspace.visitForEntry(target, route, currentWork)
            try await save([row.adding(["input": input])], route)
        }
    }

    func visitDestination(_ page: Page, _ target: VisitTools) {
        guard visitTarget == target, [Page.repair, .plan].contains(page) else { return }
        perform { [self] in
            let job = try await workspace.get("/jobs/" + target.job)
            guard
                target
                    == visitTools(
                        route, job, record, user.id, workspace.queue, workspace.epoch)
            else {
                throw ServiceError(VisitStrings.jobChanged)
            }
            try await open(Route(page, job.id, target.unit, job.int("version")))
        }
    }
}
