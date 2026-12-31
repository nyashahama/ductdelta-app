import Foundation

// Keep the zone on every receipt. A reply can arrive in the repeated hour
// after daylight saving ends, or on the next day in the company's time zone.
func leadTime(_ value: String, _ zone: TimeZone, sent: String? = nil) -> String {
    guard let time = timestamp(value) else { return value }
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = zone
    let sameDay = sent.flatMap(timestamp).map { calendar.isDate(time, inSameDayAs: $0) } ?? false
    let clock = DateFormatter()
    clock.locale = Locale(identifier: "en_US_POSIX")
    clock.timeZone = zone
    let date = sameDay ? "" : "d MMM yyyy · "
    clock.dateFormat = date + (zone == .gmt ? "HH:mm 'UTC'" : "HH:mm z")
    return clock.string(from: time)
}

func helpVisit(_ path: String) -> String? {
    let parts = path.split(separator: "/")
    guard parts.count == 3, parts.first == "sessions", parts.last == "help" else { return nil }
    return String(parts[1])
}

func cacheAllowed(_ path: String) -> Bool {
    let route = String(path.prefix(while: { $0 != "?" }))
    return !route.hasPrefix("/library/") && route != "/help" && !route.hasPrefix("/help/")
        && route != "/auth/sessions" && !route.hasSuffix("/follow-up")
}

func helpCopy(_ data: Record, _ visit: String, _ user: String) -> Record {
    let answers = data.rows("requests").filter {
        !$0.id.isEmpty && $0.str("session_id") == visit && $0.str("requested_by") == user
            && $0.str("status") == "answered" && !$0.str("reply").trimmed.isEmpty
    }
    return ["saved": true, "requests": answers]
}

// An idempotent retry can return the question after a reply, cancellation or
// visit end. Only a complete server receipt can retire a local draft.
private let questionFields = ["id", "session_id", "job_id", "requested_by", "recipient_id", "question"]

private func leadReceipt(_ row: Record) -> Bool {
    guard !row.flag("saved"), questionFields.allSatisfy({ !row.str($0).trimmed.isEmpty }),
        timestamp(row.str("requested_at")) != nil
    else { return false }

    let acknowledged = row.str("acknowledged_at")
    let answered = row.str("answered_at")
    let cancelled = row.str("cancelled_at")
    let reply = row.str("reply").trimmed
    if !acknowledged.isEmpty && timestamp(acknowledged) == nil { return false }
    let status = row.str("status")
    if status == "answered" {
        return !acknowledged.isEmpty && timestamp(answered) != nil && !reply.isEmpty && cancelled.isEmpty
    }
    guard answered.isEmpty, reply.isEmpty else { return false }
    if status == "cancelled" { return timestamp(cancelled) != nil }
    guard cancelled.isEmpty else { return false }
    switch status {
    case "sent": return acknowledged.isEmpty
    case "acknowledged": return !acknowledged.isEmpty
    case "ended": return true
    default: return false
    }
}

func sameQuestion(_ receipt: Record, _ row: Record) -> Bool {
    leadReceipt(receipt) && questionFields.allSatisfy { receipt.str($0) == row.str($0) }
}

func sentQuestion(
    _ row: Record, _ id: String, _ session: String, _ user: String, _ recipient: String, _ text: String
) -> Bool {
    !id.isEmpty && row.id == id && row.str("session_id") == session && row.str("requested_by") == user
        && row.str("recipient_id") == recipient && row.str("question") == text && leadReceipt(row)
}

func sentReply(_ row: Record, _ id: String, _ recipient: String, _ text: String) -> Bool {
    !id.isEmpty && row.id == id && row.str("recipient_id") == recipient && row.str("status") == "answered"
        && row.str("reply") == text && leadReceipt(row)
}

extension FieldModel {
    var waitingForReply: Bool {
        route.page == .help && !busy && !workspace.offline
            && record.rows("requests").contains {
                ["sent", "acknowledged"].contains($0.str("status"))
            }
    }

    // A successful read can recover a lost POST. A competing edit remains a draft.
    func reconcileMessages(_ data: Record) throws {
        guard !data.flag("saved") else { return }
        let matches =
            route.page == .help
            ? data.rows("requests").contains {
                sentQuestion($0, field("_key"), route.id, user.id, field("recipient"), field("question"))
            } : sentReply(data, route.id, user.id, field("reply"))
        if matches {
            try workspace.saveDraft(route.draft, fields: nil)
            clearForm()
            notice = LeadStrings.delivered
        }
    }
}

enum CopyTarget {
    case office, customer, followUp
}

struct CopyFeedback {
    let target: CopyTarget
    let copied: Bool

    func allowsSelection(in section: CopyTarget) -> Bool { target == section && !copied }

    func message(for section: CopyTarget) -> String? {
        target == section ? announcement : nil
    }

    // Announce the destination, never the content of the clipboard.
    var announcement: String {
        switch target {
        case .office: return copied ? ReportStrings.copied : ReportStrings.selectOffice
        case .customer: return copied ? OfficeStrings.customerCopied : OfficeStrings.selectCustomer
        case .followUp: return copied ? OfficeStrings.customerCopied : PlanStrings.selectUpdate
        }
    }
}

// Reopening a job can retire a report without changing its version. Compare
// the status and both displayed messages before copying either one.
struct ReportHandoff: Equatable {
    let id, job, asset, session, confirmer: String
    let version: Int
    let current: Bool?
    let office: String
    private let customerText: String

    init(_ report: Record, _ evidence: RepairEvidence? = nil) {
        id = report.id
        job = report.str("job_id")
        asset = report.str("asset_id")
        session = report.str("session_id")
        confirmer = report.str("confirmed_by")
        version = report.int("version")
        current = report.bool("current_for_job")
        // This is the service's stored FSM summary format, independent of the app's labels.
        let summary = report.str("fsm_summary")
        office =
            confirmedResult(report, evidence) == "restored"
            ? summary
            : summary.components(separatedBy: "\n")
                .filter { !$0.hasPrefix("Service at visit: Repaired and checked") }.joined(separator: "\n")
        let unconfirmed = ["saved", "pending", "refused"].contains(where: report.flag)
        customerText = unconfirmed || report.str("action").trimmed.isEmpty ? "" : customerReport(report, evidence)
    }

    func text(customer: Bool, offline: Bool) -> String? {
        guard !id.trimmed.isEmpty, !job.trimmed.isEmpty, !asset.trimmed.isEmpty, version > 0,
            !customer || (!offline && current == true)
        else { return nil }
        let message = customer ? customerText : office
        return message.trimmed.isEmpty ? nil : message
    }

    func verifies(_ previous: ReportHandoff) -> Bool {
        id == previous.id && job == previous.job && asset == previous.asset && session == previous.session
            && confirmer == previous.confirmer && version >= previous.version
    }
}

extension Workspace {
    // Use the same job history on a copy check as on first open. A reopened
    // job can retire its latest report without changing the report version.
    func handoffSource(_ row: Record, _ route: Route, _ previous: ReportHandoff) -> Record? {
        guard route.page == .report, validSession(origin, profile), readableReport(row, route.id),
            !row.flag("pending"), !row.flag("saved"), ReportHandoff(row).verifies(previous)
        else { return nil }
        let source = reportOptions(previous.job, row, offline: false)?.source
        if !route.context.isEmpty && (route.context != previous.job || source == nil) { return nil }
        if let source { return source.verified(row, profile) }
        return row
    }
}
