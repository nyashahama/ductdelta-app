import Foundation

struct EarlierReading: Hashable {
    let step: Int, title: String
    let value: String, unit: String
    let recorded: String, recordedUnit: String
    fileprivate let resultID: String
    fileprivate let removal: DraftRemoval
}

extension Workspace {
    func discardEarlierReading(_ review: EarlierReading, _ route: Route, _ job: Record, _ visit: Record) throws {
        let current = try currentDecision(Route(.visit, route.id, route.context), job)
        guard earlierReading(route, job, visit) == review,
            earlierReading(route, current.job, current.visit) == review
        else {
            throw ServiceError(DraftStrings.readingChanged)
        }
        try discardDraft(review.removal)
    }

    func earlierReading(_ route: Route, _ job: Record, _ visit: Record) -> EarlierReading? {
        let draft = drafts.obj(route.draft)
        guard job.id == route.context, !job.obj("asset").id.isEmpty, job.obj("asset").id == job.str("asset_id"),
            visitWritable(job, visit, profile.obj("user").id, queue),
            let card = savedStep(route, draft, visit), let removal = draftRemoval(route.draft)
        else { return nil }
        let events = displayVisit(visit).rows("events")
        guard !events.contains(where: safetyStop),
            zip(events, events.dropFirst()).allSatisfy({ $0.int("seq") < $1.int("seq") })
        else { return nil }

        // Only the selected check can supply a result. A later check can
        // have the same target and units, and an earlier result can be corrected.
        let responses = events.filter {
            ["reading", "skip", "answer"].contains($0.str("kind"))
                && $0.obj("payload").int("for_card_seq") == route.version
        }
        guard responses.count == 1, let original = responses.first, original.int("seq") > route.version,
            !original.id.isEmpty, !original.flag("pending")
        else { return nil }
        let corrections = events.filter {
            guard $0.str("kind") == "correction" else { return false }
            let payload = $0.obj("payload")
            return payload.int("corrects_seq") == original.int("seq")
                || payload.str("corrects_event_id") == original.id
        }
        guard corrections.allSatisfy({ !$0.flag("pending") && $0.int("seq") > original.int("seq") }) else {
            return nil
        }
        let result = latestResult([original] + corrections)
        let skipped = original.str("kind") == "skip" && corrections.isEmpty
        guard
            skipped
                || result?.value != nil
                    && convertReading(0, result?.unit ?? "", card.obj("expected").str("unit")) != nil
        else { return nil }
        return EarlierReading(
            step: card.int("step"), title: card.str("title"), value: draft.str("reading"), unit: draft.str("unit"),
            recorded: result?.text ?? DraftStrings.skipped, recordedUnit: result?.unit ?? "",
            resultID: result?.id ?? original.id, removal: removal)
    }
}
