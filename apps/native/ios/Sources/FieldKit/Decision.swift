import Foundation

struct RepairStart {
    let job: Record
    let visit: Record
    var target: Route { Route(.repair, job.id, job.str("asset_id"), job.int("version")) }
}

private let changedConclusion = ServiceError("The visit or assignment changed. Check the work order and try again.")

extension Workspace {
    func currentDecision(_ route: Route, _ original: Record) throws -> RepairStart {
        try expireIfNeeded()
        guard route.page == .visit, signedIn, !updateRequired, !original.id.isEmpty, original.id == route.context
        else {
            throw changedConclusion
        }
        let job = try cached("/jobs/" + original.id)
        let source = try cached(route.path)
        let visit = displayVisit(keepingSteps(source, job.obj("session")))
        guard job.id == original.id, job.int("version") >= original.int("version"), job.int("version") > 0,
            job.str("asset_id") == original.str("asset_id"), job.obj("asset").id == job.str("asset_id"),
            visit.id == route.id, visitWritable(job, visit, profile.obj("user").id, queue)
        else { throw changedConclusion }
        return RepairStart(job: job, visit: visit)
    }

    func queueDecision(
        _ route: Route, _ original: Record, _ shown: Record, _ seq: Int, _ accept: Bool, _ fields: [String: String]
    ) throws -> Record {
        let current = try currentDecision(route, original)
        let previous = displayVisit(shown)
        guard shown.id == route.id, shown.str("job_id") == original.id, !missingStep(current.visit),
            current.visit.str("status") == "concluded",
            let card = currentCard(current.visit), card.str("kind") == "conclude", card.int("seq") == seq,
            let displayed = currentCard(previous), displayed.int("seq") == seq,
            displayed.obj("conclusion").str("cause") == card.obj("conclusion").str("cause"),
            !queue.contains(where: { $0.str("resource_id") == route.id && $0["error"] != nil })
        else { throw changedConclusion }
        var body: Record = ["event_id": uuid7(), "card_seq": seq, "decision": accept ? "accept" : "reject"]
        if !accept {
            let reason = fields[StepDraft(seq).rejection]?.trimmed ?? ""
            guard !reason.isEmpty else { throw ServiceError("Enter a reason to continue.") }
            body["reason"] = reason
        }
        let row = change(route.id, route.path + "/conclusion", body)
        let keep = remainingVisitFields(fields, row)
        try enqueue([row], draft: route.draft, retaining: keep.isEmpty ? nil : keep)
        return row
    }

    // The outbox owns the send. Releasing the UI after 1.5 seconds must not
    // cancel it, replace a report being typed, or submit another decision.
    func sendDecision(limitMs: Int = 1500, settled: @escaping @MainActor () -> Void) async throws {
        let generation = epoch
        let signal = AsyncStream<Void>.makeStream()
        Task { [self] in
            if epoch == generation { try? await sync(interrupt: false) }
            settled()
            signal.continuation.finish()
        }
        let timer = Task {
            try? await Task.sleep(for: .milliseconds(limitMs))
            signal.continuation.finish()
        }
        for await _ in signal.stream {}
        timer.cancel()
        try Task.checkCancellation()
        guard epoch == generation, signedIn, !updateRequired else { throw CancellationError() }
    }
}

extension FieldModel {
    func decide(_ seq: Int, _ accept: Bool) {
        let screen = route
        let job = currentWork
        let shown = record
        let generation = workspace.epoch
        perform { [self] in
            guard generation == workspace.epoch, route == screen else { return }
            let row = try workspace.queueDecision(screen, job, shown, seq, accept, fields)
            fields = remainingVisitFields(fields, row)
            try await workspace.sendDecision { [weak self] in
                guard let self else { return }
                if signedIn && !workspace.signedIn {
                    streamFailed(CancellationError())
                    return
                }
                guard generation == workspace.epoch, !busy else { return }
                if route.page == .repair, route.id == job.id, record.obj("session").id == screen.id {
                    do { try reconcileRepair() } catch { self.error = error.localizedDescription }
                    revision += 1
                    return
                }
                guard route == screen else { return }
                if let latest = try? workspace.cached(screen.path), latest.id == screen.id {
                    record = latest
                    revision += 1
                }
            }
            guard route == screen else { return }
            let pending = workspace.queue.first { $0.id == row.id }
            if pending?["error"] != nil {
                try await open(Route(.sync))
                return
            }
            let review = try workspace.currentDecision(screen, job)
            record = try workspace.cached(screen.path)
            if pending != nil { notice = "Decision saved on this phone. Waiting to sync." }
            if accept && acceptedProposal(review.visit)?.int("seq") == seq {
                try await open(review.target, review: review)
            }
        }
    }
}
