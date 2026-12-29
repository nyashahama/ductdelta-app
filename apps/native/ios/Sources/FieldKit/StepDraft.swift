import Foundation

// Visit drafts survive navigation and restart. Only a reviewed check can supply
// a sequence for a new report. Older unscoped fields stay available for review.
struct StepDraft: Equatable {
    let seq: Int
    init(_ seq: Int) { self.seq = seq }
    var skip: String { "skip-\(seq)" }
    var feedback: String { "feedback-\(seq)" }
    var details: String { "why-\(seq)" }
    var rejection: String { "reason-\(seq)" }
    static let skips = ["unsafe", "no_access", "no_tool", "not_applicable", "other"]
    static let reasons = [
        "wrong_unit_type", "already_checked", "unsafe_suggestion", "inaccurate_citation", "other",
    ]

    // Restore the relevant form without borrowing choices from another step.
    // An unsent safety concern takes priority when both reasons were saved.
    func firstAction(_ fields: [String: String]) -> StepAction {
        if fields[skip] == "unsafe" { return .skip }
        if fields[feedback] == "unsafe_suggestion" { return .feedback }
        if Self.skips.contains(fields[skip] ?? "") { return .skip }
        return Self.reasons.contains(fields[feedback] ?? "") ? .feedback : .skip
    }

    func report(_ kind: String, _ visit: Record, _ fields: [String: String]) -> StepReport? {
        let reason = fields[kind == "skip" ? skip : feedback] ?? ""
        guard kind == "skip" && Self.skips.contains(reason) || kind == "feedback" && Self.reasons.contains(reason),
            visit.str("status") == "active", let card = currentCard(visit), card.int("seq") == seq,
            card.str("kind") != "conclude",
            let event = visit.rows("events").last(where: { $0.str("kind") == "step_card" }),
            !event.flag("pending"), event.int("seq") == seq
        else { return nil }
        return StepReport(
            visit: visit.id, job: visit.str("job_id"), eventID: event.id, draft: self,
            kind: kind, reason: reason, note: fields[details]?.trimmed ?? "")
    }
}

enum StepAction: String, CaseIterable {
    case skip, feedback

    var label: String { self == .skip ? VisitStrings.skipMode : VisitStrings.reportMode }
    var question: String { self == .skip ? VisitStrings.skipQuestion : VisitStrings.reportQuestion }
    var reasons: [String] { self == .skip ? StepDraft.skips : StepDraft.reasons }
    func field(_ draft: StepDraft) -> String { self == .skip ? draft.skip : draft.feedback }

    func button(_ report: StepReport?) -> String {
        if report?.stopsChecks == true {
            return self == .skip ? VisitStrings.unsafe : VisitStrings.stopAndReport
        }
        return self == .skip ? VisitStrings.skipCheck : VisitStrings.requestAnother
    }
}

struct StepReport: Equatable {
    let visit: String, job: String, eventID: String, draft: StepDraft
    let kind: String, reason: String, note: String
    var stopsChecks: Bool { reason == "unsafe" || reason == "unsafe_suggestion" }
}

extension Workspace {
    func queueStepReport(_ route: Route, _ job: Record, _ shown: StepReport, _ fields: [String: String]) throws
        -> Record
    {
        let current = try currentDecision(route, job)
        guard shown.draft.report(shown.kind, current.visit, fields) == shown else {
            throw ServiceError(VisitStrings.changedBeforeSubmit)
        }
        guard shown.note.unicodeScalars.count <= 1000, !shown.note.utf8.contains(0) else {
            throw ServiceError(VisitStrings.detailsLimit)
        }
        var payload: Record = ["for_card_seq": shown.draft.seq, "reason": shown.reason]
        if !shown.note.isEmpty { payload["note"] = shown.note }
        if shown.kind == "feedback" { payload["request_alternative"] = !shown.stopsChecks }
        let row = event(route.id, shown.kind, payload)
        let keep = remainingVisitFields(fields, row)
        try enqueue([row], draft: route.draft, retaining: keep.isEmpty ? nil : keep)
        return row
    }
}

extension FieldModel {
    func sendStepReport(_ shown: StepReport, _ generation: Int) {
        let screen = route
        perform { [self] in
            guard workspace.epoch == generation, route == screen, editingResult == nil,
                shown.draft.report(shown.kind, workspace.displayVisit(record), fields) == shown
            else { return }
            let row = try workspace.queueStepReport(screen, currentWork, shown, fields)
            clearForm()
            try await finishSave([row], screen)
        }
    }
}

struct UnsentStepFields {
    let seq: Int, names: [String], text: String
}

func unsentStepFields(_ fields: [String: String], _ card: Record?, _ proposal: ProposalFeedback?)
    -> [UnsentStepFields]
{
    var current = Set<String>()
    if let card {
        let draft = StepDraft(card.int("seq"))
        current.formUnion(
            card.str("kind") == "conclude" ? [draft.rejection] : [draft.skip, draft.feedback, draft.details])
    }
    if let proposal { current.formUnion([proposal.reason, proposal.note]) }
    let labels = [
        ("skip", VisitStrings.skip), ("feedback", VisitStrings.feedback), ("why", VisitStrings.details),
        ("reason", VisitStrings.rejectReason),
        ("proposal-reason", VisitStrings.proposalFeedback), ("proposal-note", VisitStrings.proposalDetails),
    ]
    let sequences = Set(fields.keys.compactMap { $0.split(separator: "-").last.flatMap { Int($0) } }).union([0])
    return sequences.sorted().compactMap { seq in
        var names = [String]()
        var lines = [String]()
        for (key, label) in labels {
            let name = seq == 0 ? key : "\(key)-\(seq)"
            guard !current.contains(name), let value = fields[name]?.trimmed, !value.isEmpty else { continue }
            names.append(name)
            let choice = ["skip", "feedback", "proposal-reason"].contains(key)
            lines.append(label + " · " + (choice ? VisitStrings.reason(value).fallback(value) : value))
        }
        return names.isEmpty ? nil : UnsentStepFields(seq: seq, names: names, text: lines.joined(separator: "\n"))
    }
}
