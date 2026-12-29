import Foundation

// Pin both typed and recorded answers to a delivered instruction.
func stepEventID(_ visit: Record, _ seq: Int) -> String? {
    guard let step = visit.rows("events").last(where: { $0.str("kind") == "step_card" }),
        step.int("seq") == seq, !step.id.trimmed.isEmpty, !step.flag("pending")
    else { return nil }
    return step.id
}

// Capture the check when drawing the control, including the event identity.
// Another phone or a pending sync may update the journal before the tap.
struct StepEntry {
    let screen: Route
    let epoch: Int
    let sequence: Int
    private let eventID: String?

    init(_ screen: Route, _ epoch: Int, _ visit: Record, _ sequence: Int) {
        self.screen = screen
        self.epoch = epoch
        self.sequence = sequence
        eventID = stepEventID(visit, sequence)
    }

    enum Value {
        case reading(String, String, confirmed: Bool)
        case choice(String)
        case text(String)
    }

    func response(_ input: Value, _ current: Record, _ fields: [String: String], _ specs: [String: UnitSpec])
        -> Record?
    {
        guard screen.id == current.id, screen.context == current.str("job_id"), current.str("status") == "active",
            let card = currentCard(current), card.int("seq") == sequence,
            let eventID, stepEventID(current, sequence) == eventID
        else { return nil }

        var payload: Record = ["for_card_seq": sequence]
        let kind = card.str("kind")
        switch input {
        case .reading(let digits, let unit, let confirmed):
            guard screen.page == .reading, screen.version == sequence, kind == "test",
                fields["reading"]?.trimmed == digits, fields["unit"]?.trimmed == unit,
                meterUnits(card.obj("expected").str("unit"), specs).contains(unit),
                let spec = specs[unit], let number = spec.parse(digits), spec.unusual(number) == confirmed
            else { return nil }
            payload["quantity"] = ["unit": unit, "value": number] as Record
            payload["confirmed_out_of_range"] = confirmed
            return event(screen.id, "reading", payload)
        case .choice(let choice):
            guard card.strings("choices").contains(choice) else { return nil }
            payload["choice"] = choice
        case .text(let text):
            guard fields["answer-\(sequence)"]?.trimmed == text, VisitText(text).enabled else { return nil }
            payload["text"] = text
        }
        guard screen.page == .visit, ["ask", "inspect"].contains(kind) else { return nil }
        return event(screen.id, "answer", payload)
    }
}

extension FieldModel {
    func submitStep(_ entry: StepEntry, _ value: StepEntry.Value) {
        perform { [self] in
            guard route == entry.screen, workspace.epoch == entry.epoch, !draftWriteFailed else { return }
            let visit = Route(.visit, route.id, route.context)
            let current: RepairStart
            do { current = try workspace.currentDecision(visit, currentWork) } catch {
                record = [:]
                flush()
                throw error
            }
            guard let row = entry.response(value, current.visit, fields, specs) else {
                // Let the existing comparison or safety screen take over immediately.
                let log = try workspace.cached(route.path)
                record = keepingSteps(log, current.job.obj("session")).adding(["saved": true])
                guard flush() else { return }
                throw ServiceError(VisitStrings.changedBeforeSubmit)
            }
            try await save([row], visit)
        }
    }
}
