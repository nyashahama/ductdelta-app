import Foundation

struct SyncCounts {
    let waiting,attention,drafts:Int

    init(_ queue:[Record],_ draftCount:Int) {
        attention = queue.filter { $0["error"] != nil }.count
        waiting = queue.count - attention
        drafts = draftCount
    }

    var summary:String {
        ["Waiting, \(waiting)","Needs attention, \(attention)","Drafts, \(drafts)"].joinedNonEmpty()
    }

    func status(_ offline:Bool) -> String {
        let issue = attention == 0 ? "" : attention == 1 ? "1 needs attention" : "\(attention) need attention"
        let pending = waiting == 0 ? "" : "\(waiting) waiting"
        let details = [issue,pending].joinedNonEmpty()
        if offline { return "Offline · " + details.fallback("Viewing saved work") }
        return details.fallback("All changes sent")
    }
}

extension Workspace {
    var counts:SyncCounts { SyncCounts(queue,drafts.count) }
}
