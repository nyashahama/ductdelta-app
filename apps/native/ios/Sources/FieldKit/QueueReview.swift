import Foundation

// A single confirmation may cover a linked site, unit and work order.
// The order comes from the journal even when the selection is shown first.
struct QueueReview: Hashable {
    let resource: String
    let retryID: String
    let heldReport: String
    let releases: Set<String>
    let hasSite, unconfirmed: Bool
    let count: Int
    fileprivate let owner, snapshot: String
    fileprivate let epoch: Int
    fileprivate let site: DraftRemoval?

    var title: String {
        count == 1 ? "Discard this change" : "Discard all \(count) changes"
    }
    func removalContext(_ label: QueueLabel) -> String {
        count == 1 ? label.summary : label.assignment.fallback("Related changes")
    }
    var consequences: String {
        let warning =
            unconfirmed
            ? "Removing the local copy cannot undo work the server may already have received."
            : "This cannot be undone."
        return [
            count == 1 ? "" : "Remove all \(count) listed changes for this record?",
            hasSite ? "The new job’s saved site choice will also be removed." : "", warning,
        ].joinedNonEmpty("\n")
    }
}

// A unit must never take a waiting repair report with it. Require a
// separate review of that report, even if access to the job has changed.
func heldUnitReport(_ group: [Record]) -> String {
    guard
        let plate = group.first(where: {
            $0.str("path") == "/v1/assets" && $0["error"] != nil
        })
    else { return "" }
    return group.first {
        $0.str("path") == "/v1/jobs/" + plate.str("resource_id") + "/close"
            && $0.str("method") == "POST" && $0["blob"] == nil
            && ($0["error"] == nil || $0.int("status") == 424)
            && !$0.obj("body").obj("fix_record").isEmpty
    }?.id ?? ""
}

extension Workspace {
    func queueReview(_ resource: String) -> QueueReview? {
        guard !resource.isEmpty, signedIn, !updateRequired, validSession(origin, profile),
            let owner = profileScope(origin, profile)
        else { return nil }
        let group = queue.filter { $0.str("resource_id") == resource }
        guard !group.isEmpty, let bytes = try? JSONSerialization.data(withJSONObject: group, options: .sortedKeys)
        else { return nil }
        let creates = group.contains { $0.str("path") == "/v1/jobs" && $0.obj("body").id == resource }
        let site = creates ? draftRemoval(Route(.identify, resource, "", 1).draft) : nil
        let sitePreview = creates && group.contains { !$0.obj("site_preview").str("name").isEmpty }
        var retry = ""
        var releases = Set<String>()
        for row in group where row["error"] != nil {
            if releases.isEmpty {
                guard
                    captureRecovery(row)?.canRetry == true
                        || ![401, 403, 404, 409, 410, 412, 424, 426].contains(row.int("status")),
                    !refusedCancellation(row, resource), !refusedCheck(row)
                else { break }
                retry = row.id
            } else if row.int("status") != 424 {
                break
            }
            releases.insert(row.id)
        }
        return QueueReview(
            resource: resource, retryID: retry, heldReport: heldUnitReport(group), releases: releases,
            hasSite: site != nil || sitePreview,
            unconfirmed: group.contains { $0.flag("awaiting_confirmation") }, count: group.count,
            owner: owner, snapshot: localStamp(bytes), epoch: epoch, site: site)
    }

    func discard(_ review: QueueReview) throws {
        try expireIfNeeded()
        guard queueReview(review.resource) == review else {
            throw ServiceError("The saved changes have moved. Review Sync again.")
        }
        try discard(review.resource)
    }
}
