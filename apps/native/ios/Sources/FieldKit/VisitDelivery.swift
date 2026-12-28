import Foundation

enum ChangeStatus: Int {
    case waiting, awaiting, attention

    init(_ row: Record) {
        self = row["error"] != nil ? .attention : row.flag("awaiting_confirmation") ? .awaiting : .waiting
    }

    var label: String {
        switch self {
        case .waiting: return SyncStrings.queued
        case .awaiting: return SyncStrings.awaiting
        case .attention: return SyncStrings.attention
        }
    }
}

// The stop is immediate. Delivery is a separate question. A local hold
// survives a discarded report and is never proof of a server receipt.
struct VisitDelivery {
    private var changes = [String: ChangeStatus]()
    let safety: String

    init(_ visit: Record, _ queue: [Record]) {
        var stop: ChangeStatus?
        let path = "/v1/sessions/" + visit.id
        for row in queue where !visit.id.isEmpty && row.str("resource_id") == visit.id && row.str("method") == "POST" {
            let body = row.obj("body")
            let event = row.str("path") == path + "/events"
            guard event || row.str("path") == path + "/conclusion" else { continue }
            let id = event ? body.id : body.str("event_id")
            guard !id.isEmpty else { continue }
            let status = ChangeStatus(row)
            changes[id] = status
            if event, safetyStop(body), status.rawValue > (stop?.rawValue ?? -1) { stop = status }
        }
        switch stop {
        case .attention: safety = VisitStrings.safetyAttention
        case .awaiting: safety = VisitStrings.safetyAwaiting
        case .waiting: safety = VisitStrings.safetyWaiting
        case nil:
            let recorded = visit.rows("events").contains {
                !$0.flag("pending") && ["skip", "feedback", "step_card"].contains($0.str("kind")) && safetyStop($0)
            }
            safety = recorded ? VisitStrings.safetyRecorded : VisitStrings.safetyHeld
        }
    }

    func status(_ row: Record) -> String? {
        guard row.flag("pending") else { return nil }
        return changes[row.id]?.label ?? VisitStrings.pending
    }
}
