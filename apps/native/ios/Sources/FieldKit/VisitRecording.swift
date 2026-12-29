import Foundation

// The microphone may stay open across a refresh. A note follows the visit,
// but an answer also belongs to the particular instruction on screen.
struct VisitRecording: Hashable {
    let visit: VisitTools
    let seq: Int?
    private let step: String?

    init?(_ target: VisitTools?, _ session: Record, _ seq: Int? = nil) {
        guard let target, target.id == session.id else { return nil }
        visit = target
        self.seq = seq
        if let seq {
            guard let row = session.rows("events").last(where: { $0.str("kind") == "step_card" }),
                row.int("seq") == seq, !row.id.isEmpty, !row.flag("pending")
            else { return nil }
            step = row.id
        } else {
            step = nil
        }
    }
}

extension Workspace {
    func commitRecording(
        _ take: VisitRecording, _ route: Route, _ job: Record, _ fields: [String: String],
        bytes: Data, duration: Int
    ) throws -> Record {
        let changed = ServiceError(VoiceStrings.changed)
        guard take.visit.epoch == epoch, (500...60000).contains(duration) else { throw changed }
        let current = try currentDecision(route, job)
        let visit = current.visit
        let target = visitTools(route, current.job, visit, profile.obj("user").id, queue, epoch)
        guard VisitRecording(target, visit, take.seq) == take else { throw changed }

        var details: Record = ["duration_ms": duration]
        if let seq = take.seq {
            guard current.job.obj("session").str("status") == "active", visit.str("status") == "active",
                !missingStep(visit), let card = currentCard(visit), card.int("seq") == seq,
                ["ask", "inspect"].contains(card.str("kind")), !waitingForSpeech(visit, seq)
            else { throw changed }
            details["for_card_seq"] = seq
        }
        return try attach(
            route.id, bytes: bytes, kind: "audio", details: details, draft: route.draft, fields: fields)
    }
}

extension FieldModel {
    func saveRecording(_ take: VisitRecording, _ bytes: Data, _ duration: Int) {
        guard visitTarget == take.visit else { return }
        perform { [self] in
            guard visitTarget == take.visit else { throw ServiceError(VoiceStrings.changed) }
            let row = try workspace.commitRecording(
                take, route, currentWork, fields, bytes: bytes, duration: duration)
            clearForm()
            try await finishSave([row], route)
        }
    }
}
