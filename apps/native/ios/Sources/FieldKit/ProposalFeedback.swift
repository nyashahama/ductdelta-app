import Foundation

// Acceptance adds a decision event. Feedback still identifies the reviewed card.
struct ProposalFeedback: Equatable {
    let visit: String, job: String, seq: Int, eventID: String, cause: String, action: String
    var reason: String { "proposal-reason-\(seq)" }
    var note: String { "proposal-note-\(seq)" }
    static let reasons = [
        "unsafe_suggestion", "wrong_unit_type", "already_checked", "inaccurate_citation", "other",
    ]

    func remaining(_ fields: [String: String]) -> [String: String] {
        fields.filter { $0.key != reason && $0.key != note && !$0.value.trimmed.isEmpty }
    }
}

func proposalFeedback(_ visit: Record) -> ProposalFeedback? {
    guard visit.str("status") == "concluded", !missingStep(visit),
        let card = currentCard(visit) ?? acceptedProposal(visit), card.str("kind") == "conclude",
        let event = visit.rows("events").last(where: { $0.str("kind") == "step_card" }),
        event.int("seq") == card.int("seq"), !event.flag("pending")
    else { return nil }
    let proposal = card.obj("conclusion")
    return ProposalFeedback(
        visit: visit.id, job: visit.str("job_id"), seq: card.int("seq"), eventID: event.id,
        cause: proposal.str("cause"), action: proposal.str("action"))
}

extension Workspace {
    func queueProposalFeedback(
        _ route: Route, _ job: Record, _ target: ProposalFeedback, _ fields: [String: String]
    ) throws -> Record {
        let current = try currentDecision(route, job)
        guard assignedWork(job, profile.obj("user").id), proposalFeedback(current.visit) == target else {
            throw ServiceError("The suggestion changed. Review the current visit before sending feedback.")
        }
        let reason = fields[target.reason] ?? ""
        let note = fields[target.note]?.trimmed ?? ""
        guard ProposalFeedback.reasons.contains(reason) else { throw ServiceError("Choose a reason.") }
        guard note.unicodeScalars.count <= 1000, !note.utf8.contains(0) else {
            throw ServiceError("Check the feedback details. Use up to 1,000 characters.")
        }
        // A queued citation issue must never prevent an urgent safety stop.
        guard
            !queue.contains(where: { row in
                let body = row.obj("body")
                let payload = body.obj("payload")
                return row.str("resource_id") == route.id && body.str("kind") == "feedback"
                    && payload.int("for_card_seq") == target.seq && payload.str("reason") == reason
            })
        else { throw ServiceError("Feedback for this reason is already waiting to sync.") }
        var payload: Record = ["for_card_seq": target.seq, "reason": reason, "request_alternative": false]
        if !note.isEmpty { payload["note"] = note }
        let row = event(route.id, "feedback", payload)
        let keep = target.remaining(fields)
        try enqueue([row], draft: route.draft, retaining: keep.isEmpty ? nil : keep)
        return row
    }
}

extension FieldModel {
    func sendProposalFeedback(_ target: ProposalFeedback) {
        let screen = route
        let generation = workspace.epoch
        perform { [self] in
            guard generation == workspace.epoch, route == screen,
                proposalFeedback(workspace.displayVisit(record)) == target
            else { return }
            let row = try workspace.queueProposalFeedback(screen, currentWork, target, fields)
            fields = target.remaining(fields)
            notice = "Feedback saved on this phone. Waiting to sync."
            try await finishSave([row], screen)
        }
    }
}
