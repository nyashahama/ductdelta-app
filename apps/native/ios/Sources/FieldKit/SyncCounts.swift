import Foundation

struct SyncCounts {
    let waiting, attention, drafts: Int

    let allSent: Bool
    private let earlierClear: Bool

    init(_ queue: [Record], _ draftCount: Int, hasSent: Bool = false, earlierClear: Bool = true) {
        attention = queue.filter { $0["error"] != nil }.count
        waiting = queue.count - attention
        drafts = draftCount
        self.earlierClear = earlierClear
        allSent = hasSent && earlierClear && queue.isEmpty && drafts == 0
    }

    var draftDetail: String { [SyncStrings.draftsCount(drafts), SyncStrings.onlyHere].joinedNonEmpty() }

    func heading(offline: Bool, waitingOnSpeech: Bool) -> String? {
        if attention > 0 { return SyncStrings.issues(attention) }
        if waiting > 0 { return waitingOnSpeech ? SyncStrings.recordings : SyncStrings.waitingCount(waiting) }
        guard earlierClear else { return nil }
        return offline ? SyncStrings.noneWaiting : status(false)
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
        if !details.isEmpty { return details }
        if !earlierClear { return UpgradeStrings.check }
        return allSent ? SyncStrings.sent : SyncStrings.noneWaiting
    }
}

extension Workspace {
    var counts: SyncCounts {
        SyncCounts(queue, drafts.count, hasSent: !lastSync.isEmpty, earlierClear: earlierClear)
    }
}
