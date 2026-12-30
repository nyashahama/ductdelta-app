import Foundation

// The camera or microphone may stay open across a refresh. A note follows the visit,
// but an answer also belongs to the particular instruction on screen.
struct VisitCapture: Hashable {
    let visit: VisitTools
    let seq: Int?
    private let step: String?

    init?(_ target: VisitTools?, _ session: Record, _ seq: Int? = nil) {
        guard let target, target.id == session.id else { return nil }
        visit = target
        self.seq = seq
        if let seq {
            guard let id = stepEventID(session, seq) else { return nil }
            step = id
        } else {
            step = nil
        }
    }
}

extension Workspace {
    func commitRecording(
        _ take: VisitCapture, _ route: Route, _ job: Record, _ fields: [String: String],
        bytes: Data, duration: Int
    ) throws -> Record {
        let changed = ServiceError(VoiceStrings.changed)
        let current = try visitForEntry(take.visit, route, job)
        let visit = current.visit
        guard (500...60000).contains(duration), VisitCapture(take.visit, visit, take.seq) == take
        else { throw changed }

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
    func saveRecording(_ take: VisitCapture, _ bytes: Data, _ duration: Int) {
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
