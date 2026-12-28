import Foundation

struct SyncCounts {
    let waiting, attention, drafts: Int

    init(_ queue: [Record], _ draftCount: Int) {
        attention = queue.filter { $0["error"] != nil }.count
        waiting = queue.count - attention
        drafts = draftCount
    }

    var signOutWarning: String? {
        if waiting + attention == 0 {
            return drafts == 0
                ? nil
                : AccountStrings.draftsWarning
        }
        return drafts == 0
            ? AccountStrings.unsentWarning
            : AccountStrings.bothWarning
    }

    var summary: String {
        [SyncStrings.waitingLabel(waiting), SyncStrings.attentionLabel(attention), SyncStrings.draftsLabel(drafts)]
            .joinedNonEmpty()
    }

    func status(_ offline: Bool) -> String {
        let issue = attention == 0 ? "" : SyncStrings.issues(attention)
        let pending = waiting == 0 ? "" : SyncStrings.waitingCount(waiting)
        let details = [issue, pending].joinedNonEmpty()
        if offline { return SyncStrings.offlineSummary(details.fallback(SyncStrings.viewing)) }
        return details.fallback(SyncStrings.sent)
    }
}

extension Workspace {
    var counts: SyncCounts { SyncCounts(queue, drafts.count) }
}
