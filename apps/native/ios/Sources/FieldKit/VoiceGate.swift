import Foundation

enum TakeEnd { case release, send, limit, cancel, interrupt }
enum TakeResult { case review, submit, discard, interrupted }

/// Anchor every tick to the start of the take. Adding a delay to each
/// redraw can let the recorder's 60-second cutoff beat the review screen.
struct VoiceTimer {
    let start: ContinuousClock.Instant

    func tick(at now: ContinuousClock.Instant) -> (elapsed: Int, next: ContinuousClock.Instant?) {
        let elapsed = Int(start.duration(to: now).components.seconds)
        guard elapsed < 59 else { return (59, nil) }
        return (elapsed, start + .seconds(elapsed + 1))
    }
}

/// A permission dialog can outlive the touch, screen or microphone request.
final class VoiceGate {
    private var current: UUID?
    private(set) var held = false
    func begin(held: Bool) -> UUID {
        let id = UUID()
        current = id
        self.held = held
        return id
    }
    func canStart(_ id: UUID, active: Bool) -> Bool { current == id && active }
    func cancel() {
        current = nil
        held = false
    }
    func finish(_ id: UUID, reason: TakeEnd, recording: Bool = true) -> TakeResult {
        guard current == id else { return .discard }
        defer { cancel() }
        switch reason {
        case .cancel: return .discard
        case .interrupt: return .interrupted
        // Release, Send or the limit can beat the recorder's interruption callback.
        case _ where !recording: return .interrupted
        case .limit: return .review
        case .release: return held ? .submit : .discard
        case .send: return .submit
        }
    }
}

func remainingVisitFields(_ fields: [String: String], _ row: Record) -> [String: String] {
    let body = row.obj("body")
    let payload = body.obj("payload")
    var next = fields
    switch body.str("kind") {
    case "audio": break
    case "photo": if !payload.str("caption").isEmpty { next["note"] = nil }
    case "note":
        if let saved = row["input"] as? String { next[saved] = nil } else { next["note"] = nil }
    case "answer":
        let key = "answer-\(payload.int("for_card_seq"))"
        if next[key]?.trimmed == payload.str("text") { next[key] = nil }
    case "feedback", "skip":
        let draft = StepDraft(payload.int("for_card_seq"))
        next[body.str("kind") == "skip" ? draft.skip : draft.feedback] = nil
        next[draft.details] = nil
    case "correction":
        let result = payload.str("expected_result_id")
        next["correct-" + result] = nil
        next["unit-correct-" + result] = nil
    default:
        if row.str("path").hasSuffix("/conclusion"), body.str("decision") == "reject" {
            next[StepDraft(body.int("card_seq")).rejection] = nil
        }
        if row.str("path").hasSuffix("/abandon") { return [:] }
    }
    return next.filter { !$0.value.trimmed.isEmpty }
}
